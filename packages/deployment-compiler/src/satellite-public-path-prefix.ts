const PUBLIC_SATELLITE_PATH_PREFIX_PATTERN = /^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/u;
const FORBIDDEN_PUBLIC_SATELLITE_PATH_PREFIXES = ['/v1/internal', '/__archimancy'] as const;

export type PublicSatellitePathPrefixValidationResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string };

/**
 * Validates a pathPrefix exposed on the public Gateway. Enforces explicit
 * unencoded path segments ([A-Za-z0-9._~-]), rejects root "/", "." / ".."
 * segments, trailing or duplicate slashes, and blocks internal prefixes
 * ("/v1/internal", "/__archimancy") plus their ancestors in both directions.
 */
export function validatePublicSatellitePathPrefix(
  raw: unknown,
  subject: string,
): PublicSatellitePathPrefixValidationResult {
  if (raw === undefined) {
    return {
      ok: false,
      message: `${subject} must declare an explicit pathPrefix when exposed on the public Gateway.`,
    };
  }
  if (
    typeof raw !== 'string'
    || !PUBLIC_SATELLITE_PATH_PREFIX_PATTERN.test(raw)
    || raw.split('/').slice(1).some((segment) => segment === '.' || segment === '..')
  ) {
    return {
      ok: false,
      message: `${subject} pathPrefix "${String(raw)}" must use explicit unencoded path segments ([A-Za-z0-9._~-]) starting with "/" (not root "/", no trailing slash, empty, ".", or ".." segments).`,
    };
  }
  const lower = raw.toLowerCase();
  if (
    FORBIDDEN_PUBLIC_SATELLITE_PATH_PREFIXES.some(
      (forbidden) => lower === forbidden || lower.startsWith(`${forbidden}/`) || forbidden.startsWith(`${lower}/`),
    )
  ) {
    return {
      ok: false,
      message: `${subject} must not expose internal pathPrefix "${raw}" (or an ancestor of an internal prefix) on the public Gateway.`,
    };
  }
  return { ok: true, value: raw };
}
