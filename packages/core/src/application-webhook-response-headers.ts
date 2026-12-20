/**
 * Response headers a webhook route may declare and set on its successful
 * response, for example a verification handshake that echoes a nonce.
 * Framework, transport, caching, cookie and cross-origin headers stay with
 * the framework.
 */
export const maximumApplicationWebhookResponseHeaders = 8;
export const maximumApplicationWebhookResponseHeaderValueBytes = 1024;
const reserved = new Set([
  'age', 'allow', 'authorization', 'cache-control', 'clear-site-data', 'connection', 'content-disposition',
  'content-encoding', 'content-language', 'content-length', 'content-location', 'content-range',
  'content-security-policy', 'content-type', 'cookie', 'date', 'etag', 'expires', 'host', 'keep-alive',
  'last-modified', 'link', 'location', 'permissions-policy', 'pragma', 'proxy-authenticate', 'referrer-policy',
  'refresh', 'retry-after', 'server', 'set-cookie', 'strict-transport-security', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'vary', 'via', 'www-authenticate', 'x-content-type-options', 'x-frame-options',
]);
const reservedPrefixes = ['access-control-', 'cross-origin-', 'proxy-', 'sec-', 'x-archimancy-', 'x-forwarded-'];

/** Lowercase header token that is not reserved by the framework. */
export function isApplicationWebhookResponseHeaderName(name: unknown): name is string {
  return typeof name === 'string' && /^[a-z][a-z0-9-]{0,63}$/u.test(name) && !name.endsWith('-')
    && !reserved.has(name) && !reservedPrefixes.some(prefix => name.startsWith(prefix));
}

/** Visible ASCII, spaces and tabs only, bounded. */
export function isApplicationWebhookResponseHeaderValue(value: unknown): value is string {
  return typeof value === 'string' && value.length <= maximumApplicationWebhookResponseHeaderValueBytes
    && /^[\t\x20-\x7e]*$/u.test(value);
}

export function validApplicationWebhookResponseHeaderNames(names: unknown): names is readonly string[] {
  return Array.isArray(names) && names.length >= 1 && names.length <= maximumApplicationWebhookResponseHeaders
    && new Set(names).size === names.length && names.every(isApplicationWebhookResponseHeaderName);
}
