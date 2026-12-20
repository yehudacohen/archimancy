/** Private SQL result decoder only. A number is DATA, never a clock/owner
 * grant. Only the canonical active repository issues the fixed SQL query.
 * No package export, caller callback, timestamp default or host-clock fallback. */
export function decodePublicInvocationAdmissionTime(rows: readonly Record<string, unknown>[]): number {
  const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_UNAVAILABLE'); };
  if (!Array.isArray(rows) || rows.length !== 1) return unavailable();
  const entry = Object.getOwnPropertyDescriptor(rows, '0');
  const row: unknown = entry && 'value' in entry ? entry.value : undefined;
  if (!row || typeof row !== 'object' || Array.isArray(row)
    || (Object.getPrototypeOf(row) !== Object.prototype && Object.getPrototypeOf(row) !== null)) return unavailable();
  const keys = Reflect.ownKeys(row);
  if (keys.length !== 1 || keys[0] !== 'admission_time_ms') return unavailable();
  const field = Object.getOwnPropertyDescriptor(row, 'admission_time_ms');
  const raw: unknown = field && 'value' in field ? field.value : undefined;
  // ::text fixes the real driver contract. Refuse coercion, getter/toJSON,
  // signs, whitespace, decimal/exponent forms and unsafe integer rounding.
  if (typeof raw !== 'string' || raw.length > 16 || !/^(?:0|[1-9][0-9]*)$/u.test(raw)) return unavailable();
  const milliseconds = Number(raw);
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) return unavailable();
  return milliseconds;
}
