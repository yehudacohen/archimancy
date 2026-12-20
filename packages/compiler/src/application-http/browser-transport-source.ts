/** Existing optional HTTP Origin metadata. This is not CSRF or admission. */
export function applicationHttpOriginMetadataSource(): string {
  return `function normalizedRequestOrigin(request) {
  const candidate = request.headers.get('origin');
  if (!candidate) return undefined;
  try {
    const origin = new URL(candidate);
    if (origin.protocol !== 'http:' && origin.protocol !== 'https:') return undefined;
    if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) return undefined;
    return origin.origin;
  } catch {
    return undefined;
  }
}`;
}

/** Private, UNSELECTED building block for the proposed public-mutation path.
 * It grants no identity/operation authority and reads no credentials or body.
 * The real route must separately validate current policy, authentication,
 * abuse budgets, original idempotency, transactional effects and result scope.
 * Existing HTTP routes emit only applicationHttpOriginMetadataSource above. */
export function applicationHttpBrowserMutationTransportSource(
  selectedOrigin: string,
  allowLoopbackHttp = false,
): string {
  if (typeof selectedOrigin !== 'string' || selectedOrigin.length > 2_048
    || typeof allowLoopbackHttp !== 'boolean') throw new Error('HTTP_BROWSER_ORIGIN_POLICY_INVALID');
  let origin: URL;
  try { origin = new URL(selectedOrigin); }
  catch { throw new Error('HTTP_BROWSER_ORIGIN_POLICY_INVALID'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if (origin.origin !== selectedOrigin || origin.username || origin.password
    || origin.pathname !== '/' || origin.search || origin.hash
    || (origin.protocol !== 'https:' && !(allowLoopbackHttp && origin.protocol === 'http:' && loopback))) {
    throw new Error('HTTP_BROWSER_ORIGIN_POLICY_INVALID');
  }
  // Bind the host-selected canonical literal before source emission. No
  // request URL/Host/forwarded header can select the allowed origin.
  return `function assertPublicBrowserMutationTransport(request) {
  if (request.signal.aborted) throw new HttpFailure(400, 'browser_mutation_aborted');
  if (request.method !== 'POST') throw new HttpFailure(405, 'browser_mutation_method');
  if (request.headers.get('origin') !== ${JSON.stringify(selectedOrigin)}) throw new HttpFailure(403, 'browser_mutation_origin');
  if (request.headers.get('sec-fetch-site') !== 'same-origin'
    || !['cors', 'same-origin'].includes(request.headers.get('sec-fetch-mode'))
    || request.headers.get('sec-fetch-dest') !== 'empty') throw new HttpFailure(403, 'browser_mutation_fetch_metadata');
  if (request.headers.get('x-archimancy-browser-mutation') !== '1') throw new HttpFailure(403, 'browser_mutation_header');
  const contentType = request.headers.get('content-type');
  if (contentType === null || !/^application\\/json(?:\\s*;\\s*charset\\s*=\\s*utf-8)?$/iu.test(contentType)) throw new HttpFailure(415, 'browser_mutation_content_type');
  // Transport eligibility only; absence of a throw is never a nominal grant.
}`;
}
