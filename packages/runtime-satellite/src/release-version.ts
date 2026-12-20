/**
 * Release version order: `major.minor.patch` with an optional `-prerelease`
 * (dot-separated, numeric parts compared as numbers); a prerelease sorts
 * before its release. Build metadata (`+...`) is not allowed in a release.
 */
export function compareSatelliteVersions(left: string, right: string): number {
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  if (a.pre.length === 0 || b.pre.length === 0) return Math.sign(b.pre.length - a.pre.length);
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index += 1) {
    const x = a.pre[index];
    const y = b.pre[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const numeric = /^\d+$/u.test(x) && /^\d+$/u.test(y);
    const difference = numeric ? Number(x) - Number(y) : x < y ? -1 : x > y ? 1 : 0;
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

export function isSatelliteVersion(value: string): boolean {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.test(value);
}

function parse(version: string): { readonly core: readonly number[]; readonly pre: readonly string[] } {
  if (!isSatelliteVersion(version)) throw new Error(`Unexpected release version ${version}.`);
  const [core = '', pre] = version.split(/-(.*)/su, 2);
  return { core: core.split('.').map(Number), pre: pre ? pre.split('.') : [] };
}
