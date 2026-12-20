function options(value: unknown): Record<string, unknown> | undefined {
  if (value == null) return {};
  return typeof value === 'object' && !Array.isArray(value) ? { ...value } : undefined;
}

/** Docker driver options are a string map. The daemon may serialize keys in
 * a different order on inspect. Every key and value must still match. */
export function sameLocalVolumeOptions(actual: unknown, expected: unknown): boolean {
  const observed = options(actual), selected = options(expected);
  return !!observed && !!selected && Object.keys(observed).length === Object.keys(selected).length
    && Object.entries(selected).every(([key, value]) =>
      typeof value === 'string' && Object.hasOwn(observed, key) && observed[key] === value);
}
