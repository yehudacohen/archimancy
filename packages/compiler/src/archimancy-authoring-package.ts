/**
 * A package authors Archimancy code when it declares the authoring API as a
 * runtime dependency (`dependencies` or `peerDependencies`). Its modules are
 * bundled into the application's framework instance and their callbacks are
 * compiled like the application's own. Every other installed package stays
 * external and its bytes are never rewritten.
 */
export function declaresArchimancyAuthoringApi(declares: (dependency: string) => boolean): boolean {
  return declares('@archimancy/archimancy') || declares('@archimancy/core');
}

/** The same rule over a parsed package.json. */
export function manifestDeclaresArchimancyAuthoringApi(manifest: unknown): boolean {
  if (!manifest || typeof manifest !== 'object') return false;
  const sections = [Reflect.get(manifest, 'dependencies'), Reflect.get(manifest, 'peerDependencies')];
  return declaresArchimancyAuthoringApi(dependency => sections.some(section =>
    section !== null && typeof section === 'object' && !Array.isArray(section) && Object.hasOwn(section, dependency)));
}
