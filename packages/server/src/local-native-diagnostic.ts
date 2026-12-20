/** Internal diagnostic metadata only: no coercion, value lookup or authority. */
export function localNativeDiagnosticMember(value: unknown): string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
    && !/[^A-Za-z0-9_.:/@%+-]/u.test(value) ? value : '(invalid)';
}
