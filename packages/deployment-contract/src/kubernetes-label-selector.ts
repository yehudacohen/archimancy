import type { LabelSelector, LabelSelectorRequirement } from '@archimancy/core';

interface KeyConstraints {
  readonly inSets: (readonly string[])[];
  readonly notInValues: Set<string>;
  mustExist: boolean;
  mustNotExist: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function getOrCreateConstraints(map: Map<string, KeyConstraints>, key: string): KeyConstraints {
  let constraints = map.get(key);
  if (!constraints) {
    constraints = { inSets: [], notInValues: new Set<string>(), mustExist: false, mustNotExist: false };
    map.set(key, constraints);
  }
  return constraints;
}

function collectSelectorConstraints(selector: LabelSelector, target: Map<string, KeyConstraints>): void {
  if (selector.matchLabels) {
    for (const [key, value] of Object.entries(selector.matchLabels)) {
      getOrCreateConstraints(target, key).inSets.push([value]);
    }
  }
  if (selector.matchExpressions) {
    for (const expression of selector.matchExpressions) {
      const constraints = getOrCreateConstraints(target, expression.key);
      switch (expression.operator) {
        case 'In':
          constraints.inSets.push(expression.values ?? []);
          break;
        case 'NotIn':
          for (const value of expression.values ?? []) constraints.notInValues.add(value);
          break;
        case 'Exists':
          constraints.mustExist = true;
          break;
        case 'DoesNotExist':
          constraints.mustNotExist = true;
          break;
      }
    }
  }
}

function isKeyConstraintSatisfiable(constraints: KeyConstraints): boolean {
  if (constraints.mustNotExist && (constraints.mustExist || constraints.inSets.length > 0)) {
    return false;
  }
  if (constraints.inSets.length > 0) {
    const first = constraints.inSets[0];
    if (!first || first.length === 0) return false;
    let candidates = new Set<string>(first);
    for (let i = 1; i < constraints.inSets.length; i += 1) {
      const next = new Set<string>(constraints.inSets[i]);
      candidates = new Set([...candidates].filter((value) => next.has(value)));
      if (candidates.size === 0) return false;
    }
    for (const candidate of candidates) {
      if (!constraints.notInValues.has(candidate)) return true;
    }
    return false;
  }
  return true;
}

/**
 * Parses a raw Kubernetes `LabelSelector` object (`matchLabels` and/or
 * `matchExpressions`), returning `undefined` if the structure is malformed.
 * An empty object `{}` is valid and matches all pods.
 */
export function parseKubernetesLabelSelector(raw: unknown): LabelSelector | undefined {
  if (!isPlainObject(raw)) return undefined;
  let matchLabels: Record<string, string> | undefined;
  if (raw.matchLabels !== undefined) {
    if (!isPlainObject(raw.matchLabels)) return undefined;
    const labels: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw.matchLabels)) {
      if (typeof value !== 'string') return undefined;
      labels[key] = value;
    }
    matchLabels = labels;
  }
  let matchExpressions: LabelSelectorRequirement[] | undefined;
  if (raw.matchExpressions !== undefined) {
    if (!Array.isArray(raw.matchExpressions)) return undefined;
    const parsed: LabelSelectorRequirement[] = [];
    for (const entry of raw.matchExpressions) {
      if (!isPlainObject(entry) || typeof entry.key !== 'string' || entry.key.length === 0) return undefined;
      const { operator } = entry;
      if (operator === 'In' || operator === 'NotIn') {
        if (!Array.isArray(entry.values) || !entry.values.every((value) => typeof value === 'string')) return undefined;
        parsed.push({ key: entry.key, operator, values: [...entry.values] });
      } else if (operator === 'Exists' || operator === 'DoesNotExist') {
        if (entry.values !== undefined && (!Array.isArray(entry.values) || entry.values.length > 0)) return undefined;
        parsed.push({ key: entry.key, operator });
      } else {
        return undefined;
      }
    }
    matchExpressions = parsed;
  }
  return {
    ...(matchLabels ? { matchLabels } : {}),
    ...(matchExpressions ? { matchExpressions } : {}),
  };
}

/**
 * Returns `true` when `labels` satisfies every `matchLabels` and
 * `matchExpressions` constraint in `selector`.
 */
export function kubernetesLabelSelectorMatchesLabels(
  selector: LabelSelector,
  labels: Readonly<Record<string, unknown>>,
): boolean {
  if (selector.matchLabels) {
    for (const [key, value] of Object.entries(selector.matchLabels)) {
      if (!Object.hasOwn(labels, key) || labels[key] !== value) return false;
    }
  }
  if (selector.matchExpressions) {
    for (const expression of selector.matchExpressions) {
      const hasKey = Object.hasOwn(labels, expression.key);
      const value = hasKey ? labels[expression.key] : undefined;
      switch (expression.operator) {
        case 'In':
          if (!hasKey || typeof value !== 'string' || !(expression.values ?? []).includes(value)) return false;
          break;
        case 'NotIn':
          if (hasKey && (typeof value !== 'string' || (expression.values ?? []).includes(value))) return false;
          break;
        case 'Exists':
          if (!hasKey) return false;
          break;
        case 'DoesNotExist':
          if (hasKey) return false;
          break;
      }
    }
  }
  return true;
}

/**
 * Returns `true` iff there exists at least one Kubernetes pod label map
 * satisfying both `left` and `right` (`matchLabels` and `matchExpressions`).
 */
export function kubernetesLabelSelectorsOverlap(left: LabelSelector, right: LabelSelector): boolean {
  const constraints = new Map<string, KeyConstraints>();
  collectSelectorConstraints(left, constraints);
  collectSelectorConstraints(right, constraints);
  for (const keyConstraints of constraints.values()) {
    if (!isKeyConstraintSatisfiable(keyConstraints)) return false;
  }
  return true;
}

function selectorConstrainedKeys(selector: LabelSelector): Set<string> {
  const keys = new Set<string>();
  if (selector.matchLabels) {
    for (const key of Object.keys(selector.matchLabels)) keys.add(key);
  }
  if (selector.matchExpressions) {
    for (const expression of selector.matchExpressions) keys.add(expression.key);
  }
  return keys;
}

/**
 * Checks whether two Kubernetes label selectors can overlap on a workload
 * given an optional set of known emitted pod label maps (for example, all
 * `Deployment` pod templates in a namespace).
 *
 * - Returns `false` if the two selectors are mathematically unsatisfiable together.
 * - Returns `true` if any known pod label map matches both selectors.
 * - Returns `false` if both selectors match disjoint subsets of known pod label maps.
 * - Returns `true` if either selector is empty `{}` (matches every satisfiable pod).
 * - Returns `true` if the selectors share at least one constrained label key.
 * - Returns `false` when both selectors are non-empty, constrain disjoint label
 *   keys, and no known pod label map matches both (avoids false positives across
 *   independently labeled workloads during pass-1 planning before pod labels are emitted).
 */
export function kubernetesLabelSelectorsOverlapForWorkloads(
  left: LabelSelector,
  right: LabelSelector,
  knownPodLabels: readonly Readonly<Record<string, unknown>>[] = [],
): boolean {
  if (!kubernetesLabelSelectorsOverlap(left, right)) return false;
  if (knownPodLabels.some((podLabels) => kubernetesLabelSelectorMatchesLabels(left, podLabels) && kubernetesLabelSelectorMatchesLabels(right, podLabels))) {
    return true;
  }
  if (knownPodLabels.length > 0) {
    const leftMatchesKnown = knownPodLabels.some((podLabels) => kubernetesLabelSelectorMatchesLabels(left, podLabels));
    const rightMatchesKnown = knownPodLabels.some((podLabels) => kubernetesLabelSelectorMatchesLabels(right, podLabels));
    if (leftMatchesKnown && rightMatchesKnown) return false;
  }
  const leftKeys = selectorConstrainedKeys(left);
  const rightKeys = selectorConstrainedKeys(right);
  if (leftKeys.size === 0 || rightKeys.size === 0) return true;
  for (const key of leftKeys) {
    if (rightKeys.has(key)) return true;
  }
  return false;
}
