/**
 * Shallow 1-level override semantics for runtime configuration sections.
 *
 * Rules:
 * - Only defined top-level keys in `overrides` replace keys in `defaults`.
 * - Arrays ALWAYS replace (never concatenate or deep-merge).
 * - Nested section objects are merged explicitly one section at a time so
 *   every overridden key is deterministically traceable in `explain(...)`.
 */
export interface ShallowSectionMergeResult<TSection extends object> {
  readonly resolved: TSection;
  readonly overriddenKeys: readonly (keyof TSection & string)[];
}

export function shallowMergeSection<TSection extends object>(
  defaults: TSection,
  overrides: { readonly [K in keyof TSection]?: NoInfer<TSection[K]> | undefined } | undefined,
): ShallowSectionMergeResult<TSection> {
  if (!overrides) {
    return {
      resolved: Object.freeze({ ...defaults }),
      overriddenKeys: Object.freeze([]),
    };
  }
  // typecast: TSection is an object whose enumerable properties are shallow-copied into a mutable map.
  const merged: Record<string, unknown> = { ...(defaults as Record<string, unknown>) };
  const overriddenKeys: string[] = [];
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) continue;
    merged[key] = Array.isArray(value) ? Object.freeze([...value]) : value;
    overriddenKeys.push(key);
  }
  overriddenKeys.sort();
  return {
    // typecast: merged starts from `defaults` and only assigns defined Partial<TSection> entries.
    resolved: Object.freeze(merged) as TSection,
    // typecast: every key came from Partial<TSection>.
    overriddenKeys: Object.freeze(overriddenKeys) as readonly (keyof TSection & string)[],
  };
}

export function assertDnsLabel(value: string, label: string): string {
  if (typeof value !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(value)) {
    throw new TypeError(`${label} must be a lowercase DNS label (1-63 chars of a-z, 0-9, -), got ${JSON.stringify(value)}.`);
  }
  return value;
}

export function assertPinnedVersion(value: string, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty pinned version string.`);
  }
  const normalized = value.trim();
  if (/(?:^|[:@])latest$/iu.test(normalized)) {
    throw new Error(`RUNTIME_UNPINNED_VERSION: ${label} must be pinned and cannot use floating "latest" (${JSON.stringify(value)}).`);
  }
  return normalized;
}
