// Negative alias guard only. The owning query/model registries remain the
// source of operation identity and authority. A WeakMap-only registered value
// must never be treated as an opaque ordinary callable by shape alone.
const flatAliasRequired = new WeakSet<object>();

/** @internal Retains the existing flat-alias refusal for a registered operation. */
export function requireApplicationCallbackFlatAlias(value: object): void {
  flatAliasRequired.add(value);
}

/** @internal No authority, operation lookup, or execution eligibility is issued. */
export function applicationCallbackRequiresFlatAlias(value: object): boolean {
  return flatAliasRequired.has(value);
}
