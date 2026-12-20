/** The local supervisor owns the listener and health-check endpoint together. */
export function localDevelopmentListener(environment: Readonly<Record<string, string | undefined>>): { readonly host: '127.0.0.1'; readonly port: number; readonly strictPort: true } | undefined {
  if (environment.ARCHIMANCY_LOCAL_URL === undefined) return undefined;
  const fail = () => new Error('Invalid supervised Archimancy development listener binding.');
  let endpoint: URL;
  try { endpoint = new URL(environment.ARCHIMANCY_LOCAL_URL); } catch { throw fail(); }
  const port = Number(environment.PORT);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1'
    || endpoint.username || endpoint.password || endpoint.pathname !== '/'
    || endpoint.search || endpoint.hash || environment.HOST !== '127.0.0.1'
    || !Number.isInteger(port) || port < 1 || port > 65535
    || String(port) !== environment.PORT || Number(endpoint.port || '80') !== port) {
    throw fail();
  }
  return { host: '127.0.0.1', port, strictPort: true };
}
