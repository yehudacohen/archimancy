/** Accepts only a bare loopback HTTP origin; development forwarding never leaves the host. */
export function archimancyDevelopmentApplicationOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('ARCHIMANCY_DEV_APPLICATION_ORIGIN_INVALID: expected a loopback http origin.'); }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  if (url.protocol !== 'http:' || !loopback || url.username || url.password
    || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw new Error('ARCHIMANCY_DEV_APPLICATION_ORIGIN_INVALID: expected a loopback http origin with no path, query or credentials.');
  }
  return url.origin;
}
