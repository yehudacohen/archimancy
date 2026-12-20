/** Pure reported coordinates; inventory data never grants listener ownership. */
export function applicationLocalRuntimeListenerPorts(workloads: {
  readonly processes: readonly { readonly props: { readonly healthUrl: string } }[];
  readonly workflowGateways?: readonly { readonly localEndpoint: string }[];
}): readonly number[] {
  const values = [...workloads.processes.map(process => process.props.healthUrl),
    ...(workloads.workflowGateways ?? []).map(gateway => gateway.localEndpoint)];
  const ports = values.map(value => {
    let url: URL;
    try { url = new URL(value); } catch { throw new Error('LOCAL_RUNTIME_LISTENER_URL_INVALID'); }
    const port = Number(url.port || 80);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.search || url.hash
      || !Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('LOCAL_RUNTIME_LISTENER_URL_INVALID');
    return port;
  });
  if (new Set(ports).size !== ports.length) throw new Error('LOCAL_RUNTIME_LISTENER_PORT_COLLISION');
  return Object.freeze(ports.sort((left, right) => left - right));
}
