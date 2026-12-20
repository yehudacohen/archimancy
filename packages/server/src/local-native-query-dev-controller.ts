// Private source-only tracer selection. No package/root export or public HTTP
// route. The exact controller retains its ordinary update queue and authority.
type Driver = Readonly<{ prime(queryNodeId: string): Promise<Readonly<{processId:number}>>; update(queryNodeId: string, source: string): Promise<unknown> }>;
const drivers = new WeakMap<object,Driver>();
const refuse = () => new Error('LOCAL_NATIVE_QUERY_DEV_CHECKPOINT_REQUIRED');
export function registerLocalNativeQueryDevController(controller: object, driver: Driver): void {
  if (!Object.isFrozen(controller) || drivers.has(controller)) throw refuse();
  drivers.set(controller,Object.freeze({prime:driver.prime,update:driver.update}));
}
function driverFor(controller: unknown, queryNodeId: string) {
  const driver = controller && typeof controller === 'object' ? drivers.get(controller) : undefined;
  if (!driver || typeof queryNodeId !== 'string' || !queryNodeId || queryNodeId.length>2048 || /[\r\n\0]/u.test(queryNodeId)) throw refuse();
  return driver;
}
/** Prime BEFORE an authored edit. Normal/default-off issuers refuse internally. */
export async function primeLocalNativeQueryDevController(controller: unknown, queryNodeId: string): Promise<Readonly<{processId:number}>> {
  return driverFor(controller,queryNodeId).prime(queryNodeId);
}
/** Private gate only; compiler's maintained body-only/current-disk proof remains
 * mandatory. This supplies no path, graph, provider, credentials or executor. */
export async function updateLocalNativeQueryDevController(controller: unknown, queryNodeId: string, source: string): Promise<unknown> {
  const driver = driverFor(controller,queryNodeId);
  if (typeof source !== 'string' || Buffer.byteLength(source,'utf8')>4*1024*1024) throw refuse();
  return driver.update(queryNodeId,source);
}
