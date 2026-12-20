export function normalizeOwnedReference(value: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error('Owned reference is required.');
  return normalized;
}

export function admittedOwner(
  authority: { readonly allowed: boolean; readonly principalId: string },
): string {
  if (!authority.allowed) throw new Error('Current authority is required.');
  return authority.principalId;
}
