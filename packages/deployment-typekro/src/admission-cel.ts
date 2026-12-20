/**
 * CEL literals for the platform's ValidatingAdmissionPolicies. Only plain
 * names (DNS names, labels, ARNs) are embedded, so no value can change an
 * expression's meaning.
 */
export const celString = (value: string): string => {
  if (!/^[A-Za-z0-9*._/:-]+$/u.test(value)) throw new Error(`Admission policy value ${JSON.stringify(value)} is not a plain name.`);
  return `'${value}'`;
};

export const celMap = (entries: readonly (readonly [string, string])[]): string =>
  `{${entries.map(([key, value]) => `${celString(key)}: ${celString(value)}`).join(', ')}}`;

export const celList = (values: readonly string[]): string => `[${values.map(celString).join(', ')}]`;
