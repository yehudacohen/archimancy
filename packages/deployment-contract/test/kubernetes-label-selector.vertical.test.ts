import { describe, expect, test } from 'vitest';
import {
  kubernetesLabelSelectorMatchesLabels,
  kubernetesLabelSelectorsOverlap,
  kubernetesLabelSelectorsOverlapForWorkloads,
  parseKubernetesLabelSelector,
} from '../src/index.js';

describe('kubernetes label selector helpers', () => {
  test('parseKubernetesLabelSelector accepts valid selectors and rejects malformed structures', () => {
    expect(parseKubernetesLabelSelector({})).toEqual({});
    expect(parseKubernetesLabelSelector({ matchLabels: { app: 'web' } })).toEqual({
      matchLabels: { app: 'web' },
    });
    expect(parseKubernetesLabelSelector({
      matchLabels: { tier: 'frontend' },
      matchExpressions: [
        { key: 'app', operator: 'In', values: ['web', 'api'] },
        { key: 'env', operator: 'NotIn', values: ['dev'] },
        { key: 'track', operator: 'Exists' },
        { key: 'deprecated', operator: 'DoesNotExist', values: [] },
      ],
    })).toEqual({
      matchLabels: { tier: 'frontend' },
      matchExpressions: [
        { key: 'app', operator: 'In', values: ['web', 'api'] },
        { key: 'env', operator: 'NotIn', values: ['dev'] },
        { key: 'track', operator: 'Exists' },
        { key: 'deprecated', operator: 'DoesNotExist' },
      ],
    });

    for (const invalid of [
      null,
      undefined,
      [],
      'app=web',
      { matchLabels: [] },
      { matchLabels: { app: 123 } },
      { matchExpressions: 'bad' },
      { matchExpressions: [{ key: '', operator: 'Exists' }] },
      { matchExpressions: [{ key: 'app', operator: 'Equals', values: ['web'] }] },
      { matchExpressions: [{ key: 'app', operator: 'In', values: 'web' }] },
      { matchExpressions: [{ key: 'app', operator: 'In', values: [1] }] },
      { matchExpressions: [{ key: 'app', operator: 'Exists', values: ['x'] }] },
      { matchExpressions: [{ key: 'app', operator: 'DoesNotExist', values: ['x'] }] },
    ]) {
      expect(parseKubernetesLabelSelector(invalid)).toBeUndefined();
    }
  });

  test('kubernetesLabelSelectorMatchesLabels evaluates matchLabels and all four operators safely', () => {
    const selector = {
      matchLabels: { tier: 'frontend' },
      matchExpressions: [
        { key: 'app', operator: 'In' as const, values: ['web', 'gateway'] },
        { key: 'env', operator: 'NotIn' as const, values: ['scratch'] },
        { key: 'release', operator: 'Exists' as const },
        { key: 'canary', operator: 'DoesNotExist' as const },
      ],
    };
    expect(kubernetesLabelSelectorMatchesLabels(selector, {
      tier: 'frontend',
      app: 'web',
      release: 'v1',
    })).toBe(true);
    expect(kubernetesLabelSelectorMatchesLabels(selector, {
      tier: 'frontend',
      app: 'gateway',
      env: 'prod',
      release: 'v2',
    })).toBe(true);
    expect(kubernetesLabelSelectorMatchesLabels(selector, {
      tier: 'frontend',
      app: 'web',
      env: 'scratch',
      release: 'v1',
    })).toBe(false);
    expect(kubernetesLabelSelectorMatchesLabels(selector, {
      tier: 'frontend',
      app: 'web',
      release: 'v1',
      canary: 'true',
    })).toBe(false);
    expect(kubernetesLabelSelectorMatchesLabels(selector, {
      tier: 'frontend',
      app: 'web',
    })).toBe(false);

    // Prototype keys must not match inherited Object.prototype properties.
    expect(kubernetesLabelSelectorMatchesLabels(
      { matchExpressions: [{ key: 'toString', operator: 'Exists' }] },
      {},
    )).toBe(false);
    expect(kubernetesLabelSelectorMatchesLabels(
      { matchExpressions: [{ key: 'toString', operator: 'DoesNotExist' }] },
      {},
    )).toBe(true);
  });

  test('kubernetesLabelSelectorsOverlap decides exact satisfiability for matchLabels and matchExpressions', () => {
    // Empty selector matches all pods and overlaps every satisfiable selector.
    expect(kubernetesLabelSelectorsOverlap({}, {})).toBe(true);
    expect(kubernetesLabelSelectorsOverlap({}, { matchLabels: { app: 'web' } })).toBe(true);
    expect(kubernetesLabelSelectorsOverlap({ matchLabels: { app: 'web' } }, {})).toBe(true);

    // Unsatisfiable In: [] never overlaps even with {}.
    expect(kubernetesLabelSelectorsOverlap(
      {},
      { matchExpressions: [{ key: 'app', operator: 'In', values: [] }] },
    )).toBe(false);

    // matchLabels overlap / disjointness.
    expect(kubernetesLabelSelectorsOverlap(
      { matchLabels: { app: 'web' } },
      { matchLabels: { app: 'web', component: 'api' } },
    )).toBe(true);
    expect(kubernetesLabelSelectorsOverlap(
      { matchLabels: { app: 'web' } },
      { matchLabels: { app: 'worker' } },
    )).toBe(false);
    expect(kubernetesLabelSelectorsOverlap(
      { matchLabels: { app: 'web' } },
      { matchLabels: { role: 'http' } },
    )).toBe(true);

    // In vs In.
    expect(kubernetesLabelSelectorsOverlap(
      { matchExpressions: [{ key: 'app', operator: 'In', values: ['a', 'b'] }] },
      { matchExpressions: [{ key: 'app', operator: 'In', values: ['b', 'c'] }] },
    )).toBe(true);
    expect(kubernetesLabelSelectorsOverlap(
      { matchExpressions: [{ key: 'app', operator: 'In', values: ['a', 'b'] }] },
      { matchExpressions: [{ key: 'app', operator: 'In', values: ['c', 'd'] }] },
    )).toBe(false);

    // Exists vs DoesNotExist.
    expect(kubernetesLabelSelectorsOverlap(
      { matchExpressions: [{ key: 'app', operator: 'Exists' }] },
      { matchExpressions: [{ key: 'app', operator: 'DoesNotExist' }] },
    )).toBe(false);
    expect(kubernetesLabelSelectorsOverlap(
      { matchLabels: { app: 'web' } },
      { matchExpressions: [{ key: 'app', operator: 'DoesNotExist' }] },
    )).toBe(false);
    expect(kubernetesLabelSelectorsOverlap(
      { matchExpressions: [{ key: 'app', operator: 'Exists' }] },
      { matchExpressions: [{ key: 'app', operator: 'NotIn', values: ['a', 'b'] }] },
    )).toBe(true);

    // In vs NotIn.
    expect(kubernetesLabelSelectorsOverlap(
      { matchExpressions: [{ key: 'app', operator: 'In', values: ['a'] }] },
      { matchExpressions: [{ key: 'app', operator: 'NotIn', values: ['a'] }] },
    )).toBe(false);
    expect(kubernetesLabelSelectorsOverlap(
      { matchExpressions: [{ key: 'app', operator: 'In', values: ['a', 'b'] }] },
      { matchExpressions: [{ key: 'app', operator: 'NotIn', values: ['a'] }] },
    )).toBe(true);
    expect(kubernetesLabelSelectorsOverlap(
      {
        matchExpressions: [
          { key: 'app', operator: 'In', values: ['a', 'b'] },
          { key: 'app', operator: 'In', values: ['b', 'c'] },
        ],
      },
      { matchExpressions: [{ key: 'app', operator: 'NotIn', values: ['b'] }] },
    )).toBe(false);

    // Only NotIn / DoesNotExist constraints remain satisfiable by absent key.
    expect(kubernetesLabelSelectorsOverlap(
      { matchExpressions: [{ key: 'app', operator: 'NotIn', values: ['a'] }] },
      { matchExpressions: [{ key: 'app', operator: 'DoesNotExist' }] },
    )).toBe(true);
    expect(kubernetesLabelSelectorsOverlap(
      { matchExpressions: [{ key: 'app', operator: 'NotIn', values: [] }] },
      { matchLabels: { app: 'a' } },
    )).toBe(true);

    // Self-contradictory selector never overlaps.
    expect(kubernetesLabelSelectorsOverlap(
      {
        matchLabels: { app: 'web' },
        matchExpressions: [{ key: 'app', operator: 'In', values: ['api'] }],
      },
      {},
    )).toBe(false);
  });

  test('kubernetesLabelSelectorsOverlapForWorkloads avoids false positives on disjoint known workloads while staying conservative otherwise', () => {
    expect(kubernetesLabelSelectorsOverlapForWorkloads(
      { matchLabels: { 'app.kubernetes.io/name': 'web' } },
      { matchLabels: { role: 'background' } },
      [
        { 'app.kubernetes.io/name': 'web' },
        { role: 'background' },
      ],
    )).toBe(false);

    expect(kubernetesLabelSelectorsOverlapForWorkloads(
      { matchLabels: { 'app.kubernetes.io/name': 'web' } },
      { matchLabels: { role: 'http' } },
      [
        { 'app.kubernetes.io/name': 'web', role: 'http' },
      ],
    )).toBe(true);

    // Without known pods, non-empty disjoint-key selectors do not false-positive in pass-1 planning,
    // while shared-key overlapping selectors and empty {} selectors are still flagged.
    expect(kubernetesLabelSelectorsOverlapForWorkloads(
      { matchLabels: { 'app.kubernetes.io/name': 'web' } },
      { matchLabels: { role: 'http' } },
      [],
    )).toBe(false);
    expect(kubernetesLabelSelectorsOverlapForWorkloads(
      { matchExpressions: [{ key: 'app', operator: 'In', values: ['web', 'api'] }] },
      { matchExpressions: [{ key: 'app', operator: 'In', values: ['api', 'worker'] }] },
      [],
    )).toBe(true);
    expect(kubernetesLabelSelectorsOverlapForWorkloads(
      {},
      { matchLabels: { role: 'http' } },
      [],
    )).toBe(true);

    // Identical selectors targeting a workload absent from known Deployments (e.g. StatefulSet) still collide.
    expect(kubernetesLabelSelectorsOverlapForWorkloads(
      { matchLabels: { 'app.kubernetes.io/name': 'cache' } },
      { matchLabels: { 'app.kubernetes.io/name': 'cache' } },
      [{ 'app.kubernetes.io/name': 'web' }],
    )).toBe(true);
  });
});
