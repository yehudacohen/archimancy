/** Canonical, credential-free HTTP(S) registry authority safe for evidence and diagnostics. */
export function canonicalApplicationContainerRegistryOrigin(origin: string): string {
  if (/^\$\{schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+\}$/.test(origin)) return origin;
  if (origin !== origin.trim() || [...origin].some((character) => character.charCodeAt(0) <= 0x20 || character.charCodeAt(0) === 0x7f)) {
    throw new Error('ContainerRegistry origin must not contain whitespace or control characters.');
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new Error('ContainerRegistry origin must be an absolute HTTP(S) URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('ContainerRegistry origin must use HTTP or HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('ContainerRegistry origin must not contain userinfo or credentials; use a Secret reference.');
  }
  if (parsed.search || parsed.hash || (parsed.pathname !== '' && parsed.pathname !== '/')) {
    throw new Error('ContainerRegistry origin must contain only scheme, host, and optional port.');
  }
  if (!parsed.hostname) throw new Error('ContainerRegistry origin must contain a hostname.');
  return parsed.origin;
}
