/** Method-aware ownership of authored HTTP paths at the application host. */
export function generatedApplicationHttpRoutingModule(
  routes: readonly (readonly [string, string, string])[],
  publicSurface: {
    readonly basePath?: string;
    readonly publicationPaths?: readonly string[];
    /** Framework pages a person opens; an authored route under one would hide it. */
    readonly pagePaths?: readonly { readonly path: string; readonly option: string }[];
  } = {},
): string {
  const reads = routes.filter(([key]) => key.startsWith('read:')).map(([key]) => key.slice(5));
  const postReads = routes.filter(([key]) => key.startsWith('read-post:')).map(([key]) => key.slice(10));
  const webhooks = routes.filter(([key]) => key.startsWith('webhook:')).map(([key]) => key.slice(8));
  const publicBasePath = publicSurface.basePath;
  const publicationPaths = [...new Set(publicSurface.publicationPaths ?? [])].sort();
  if (webhooks.some(path => reads.includes(path) || postReads.includes(path))) {
    throw new Error('A native query GET alias conflicts with an exclusive webhook path.');
  }
  const http = routes.filter(([key]) => key.startsWith('http:')).map(([key, _baseUrl, owner]) => {
    const separator = key.indexOf(':', 5);
    const method = key.slice(5, separator);
    const path = key.slice(separator + 1);
    if (path === '/-/healthz' || path.startsWith('/__archimancy/')) {
      throw new Error(`HTTP ${method} path ${path} conflicts with an application host reserved route.`);
    }
    const page = publicSurface.pagePaths?.find(page => path === page.path || path.startsWith(`${page.path}/`));
    if (page) {
      throw new Error(`HTTP ${method} path ${path} conflicts with the framework pages at ${page.path}. Move the route, or set ${page.option} to another path.`);
    }
    return { key, method, path, segments: path.split('/').filter(Boolean), owner };
  });
  for (const [index, route] of http.entries()) {
    const overlaps = (segments: readonly string[]) => segments.length === route.segments.length
      && route.segments.every((segment, position) => segment.startsWith(':')
        || segments[position]?.startsWith(':') || segment === segments[position]);
    if (route.method === 'GET' && reads.some(path => overlaps(path.split('/').filter(Boolean)))) {
      throw new Error(`HTTP GET path ${route.path} conflicts with a native query GET alias.`);
    }
    if (route.method === 'POST' && postReads.some(path => overlaps(path.split('/').filter(Boolean)))) {
      throw new Error(`HTTP POST path ${route.path} conflicts with a native query POST alias.`);
    }
    // The existing webhook table owns a path without method metadata. Do not
    // infer a narrower method and silently replace its authentication boundary.
    if (webhooks.some(path => overlaps(path.split('/').filter(Boolean)))) {
      throw new Error(`HTTP ${route.method} path ${route.path} conflicts with an exclusive webhook path.`);
    }
    if (http.slice(0, index).some(other => other.method === route.method
      && other.owner !== route.owner && overlaps(other.segments))) {
      throw new Error(`HTTP ${route.method} path ${route.path} has ambiguous application worker ownership.`);
    }
  }
  return `const reads = new Set(${JSON.stringify(reads)});
const postReads = new Set(${JSON.stringify(postReads)});
const webhooks = new Set(${JSON.stringify(webhooks)});
const http = ${JSON.stringify(http.map(({ owner: _owner, ...route }) => route))};
const publicBasePath = ${JSON.stringify(publicBasePath ?? null)};
const publicationPaths = ${JSON.stringify(publicationPaths)};
function matches(route, pathname) {
  const segments = pathname.split('/').filter(Boolean);
  return segments.length === route.segments.length && route.segments.every((expected, index) => expected.startsWith(':') || expected === segments[index]);
}
function reserved(pathname) {
  return pathname === '/-/healthz' || pathname.startsWith('/__archimancy/');
}
function matchesPublicSurface(pathname) {
  if (publicBasePath && (pathname === publicBasePath || pathname.startsWith(publicBasePath + '/'))) return true;
  return publicationPaths.some(prefix => pathname.startsWith(prefix + '/'));
}
export function hasApplicationHttpRoute(pathname) {
  if (matchesPublicSurface(pathname)) return true;
  if (webhooks.has(pathname)) return true;
  return !reserved(pathname) && (reads.has(pathname) || postReads.has(pathname) || http.some(route => matches(route, pathname)));
}
export function forwardAuthoredHttpRequest(request, remoteRoutes, forward) {
  const pathname = new URL(request.url).pathname;
  if (reserved(pathname)) return undefined;
  const readEndpoint = remoteRoutes.get('read:' + pathname);
  if (request.method === 'GET' && readEndpoint) return forward(request, readEndpoint, true);
  const postReadEndpoint = remoteRoutes.get('read-post:' + pathname);
  if (request.method === 'POST' && postReadEndpoint) return forward(request, postReadEndpoint, true);
  const route = http.find(route => route.method === request.method && matches(route, pathname));
  if (route) {
    const endpoint = remoteRoutes.get(route.key);
    if (!endpoint) throw new Error('Declared HTTP route has no runtime endpoint: ' + route.key);
    return forward(request, endpoint, true);
  }
  // Preserve the query gateway's 405/Allow response when no declared handler
  // owns this method. It must not claim a POST/PUT/etc. that has its own route.
  if (readEndpoint) return forward(request, readEndpoint, true);
  if (postReadEndpoint) return forward(request, postReadEndpoint, true);
  return undefined;
}
`;
}
