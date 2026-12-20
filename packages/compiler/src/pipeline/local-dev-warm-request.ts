import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Local development warm path only. One query-body edit request proves each
 * registered owner (the query selection, each output candidate) once before
 * its work and once more when the request ends. In between, a proof repeats
 * only its cheap checks. Outside a request (the cold Local start, releases,
 * packaging and every non-Local target) each proof call is the full proof.
 */
interface LocalDevWarmRequest {
  readonly proven: Map<object, { readonly final: () => Promise<void>; readonly before: Promise<unknown> }>;
}

const requests = new AsyncLocalStorage<LocalDevWarmRequest>();

/** @internal Runs one warm edit request. Every proof first used inside it runs
 * in full again after the request's work; a final failure fails the request. */
export async function withLocalDevWarmRequest<T>(run: () => Promise<T>): Promise<T> {
  if (requests.getStore()) return run();
  const request: LocalDevWarmRequest = { proven: new Map() };
  const result = await requests.run(request, run);
  for (const { final } of request.proven.values()) await final();
  return result;
}

/** @internal Full proof outside a request. Inside one: the full proof on first
 * use for `key` (its result shared by later uses after `cheap` succeeds), and
 * `final` once when the request ends. */
export function localDevWarmRequestProof<T>(key: object, full: () => Promise<T>, cheap: () => void,
  final: () => Promise<void> = async () => { await full(); }): Promise<T> {
  const request = requests.getStore();
  if (!request) return full();
  const proven = request.proven.get(key);
  if (!proven) {
    const before = full();
    request.proven.set(key, { final, before });
    return before;
  }
  // typecast: the entry for this key was created by this same proof with type T.
  return (proven.before as Promise<T>).then(value => { cheap(); return value; });
}

/** @internal Synchronous variant of `localDevWarmRequestProof` for in-memory
 * graph/owner comparisons. Outside a warm request, `full` runs on every call.
 * Inside one, `full` runs on first use for `key`, `cheap` runs on later uses,
 * and `final` runs once before the request returns. */
export function localDevWarmRequestSyncProof(key: object, full: () => void, cheap: () => void,
  final: () => Promise<void> | void = full): void {
  const request = requests.getStore();
  if (!request) { full(); return; }
  if (!request.proven.has(key)) {
    full();
    request.proven.set(key, { final: async () => { await final(); }, before: Promise.resolve() });
    return;
  }
  cheap();
}
