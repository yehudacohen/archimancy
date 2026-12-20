// Probe-only connection projection; the selected registry retains lifecycle authority.
export function harborProbePublisherHost(registryOrigin, nodePort, nodeHost) {
  if (registryOrigin === undefined) return nodeHost;
  let origin;
  try {
    if (typeof registryOrigin !== 'string') throw new Error();
    origin = new URL(registryOrigin);
  } catch {
    throw new Error('The Harbor probe publisher origin must be an absolute HTTP URL.');
  }
  if (origin.protocol !== 'http:' || !origin.hostname
    || Number(origin.port || 80) !== nodePort
    || origin.username || origin.password
    || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('The Harbor probe publisher origin must match its HTTP NodePort without credentials or a path.');
  }
  return origin.hostname;
}
