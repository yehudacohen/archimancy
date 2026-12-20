/**
 * Readable progress names for Alchemy resources. A provider implementation's
 * logical ID is its canonical identity, a URL-encoded length-prefixed key
 * such as `archimancy://applications/<app>/providers/21%3AActorRuntime%40v1alpha1%7C...`,
 * followed by a member suffix (`.container`, `.data`). The ID stays the
 * retained state identity; only what a person reads changes.
 */

const providerPrefix = /^archimancy:\/\/applications\/[^/]+\/providers\//u;

/** Splits `<n>:<value>|<n>:<value>...` and returns the parts and any unparsed remainder. */
function lengthPrefixedParts(value: string): { readonly parts: readonly string[]; readonly rest: string } | undefined {
  const parts: string[] = [];
  let index = 0;
  while (index < value.length) {
    const separator = value.indexOf(':', index);
    const digits = separator < 0 ? '' : value.slice(index, separator);
    if (!/^\d+$/u.test(digits)) return undefined;
    const end = separator + 1 + Number(digits);
    if (end > value.length) return undefined;
    parts.push(value.slice(separator + 1, end));
    index = end;
    if (value[index] !== '|') break;
    index += 1;
  }
  return parts.length ? { parts, rest: value.slice(index) } : undefined;
}

const interfaceName = (capability: string) => capability.replace(/@[^@]+$/u, '');

/**
 * `ActorRuntime (ActorRuntime.rivet) container` for a provider member;
 * any other logical ID is returned unchanged.
 */
export function applicationResourceDisplayName(logicalId: string): string {
  const prefix = providerPrefix.exec(logicalId)?.[0];
  if (!prefix) return logicalId;
  let decoded: string;
  try { decoded = decodeURIComponent(logicalId.slice(prefix.length)); } catch { return logicalId; }
  const outer = lengthPrefixedParts(decoded);
  const [capability, implementation] = outer?.parts ?? [];
  if (outer?.parts.length !== 2 || !capability || !implementation) return logicalId;
  const inner = lengthPrefixedParts(implementation);
  if (!inner || inner.rest) return logicalId;
  // Implementation keys: [kind, capability, package, export, binding|name|module, symbol?]
  // or, for an inline implementation, [kind, parent, slot, capability, package, export].
  const [kind] = inner.parts;
  const exported = kind === 'inline' ? inner.parts[5] : inner.parts[3];
  const qualifier = kind === 'binding' ? inner.parts[4]?.replace(`${capability}:`, '')
    : kind === 'named' ? inner.parts[4] : kind === 'inline' ? inner.parts[2] : undefined;
  const member = outer.rest.replace(/^\./u, '');
  return [
    interfaceName(capability),
    exported ? `(${exported})` : undefined,
    qualifier && qualifier !== 'default' ? qualifier : undefined,
    member || undefined,
  ].filter(Boolean).join(' ');
}
