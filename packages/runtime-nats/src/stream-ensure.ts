/** The two JetStream manager calls stream creation needs; both NATS client generations satisfy it. */
export interface JetStreamStreamEnsureManager {
  readonly streams: {
    info(stream: string): Promise<unknown>;
    add(config: never): Promise<unknown>;
  };
}

export type JetStreamStreamEnsureOutcome = 'created' | 'exists';

/** Find-then-add: a stream that already exists, however configured, is left exactly as it is. */
export async function ensureJetStreamStream(
  manager: JetStreamStreamEnsureManager,
  stream: string,
  wanted: { readonly subjects: readonly string[]; readonly replicas: number },
): Promise<JetStreamStreamEnsureOutcome> {
  try {
    await manager.streams.info(stream);
    return 'exists';
  } catch (cause) {
    if (!isStreamNotFound(cause)) throw cause;
  }
  try {
    // typecast: string-valued enums shared by both NATS client generations.
    await manager.streams.add({
      name: stream, subjects: [...wanted.subjects], retention: 'limits', storage: 'file',
      num_replicas: wanted.replicas, duplicate_window: 120_000_000_000,
    } as never);
    return 'created';
  } catch (cause) {
    // Another workload created it first.
    if (isStreamNameInUse(cause)) return 'exists';
    throw cause;
  }
}

/** A bounded, secret-free description of a NATS failure: its API code and a truncated message. */
export function describeJetStreamFailure(cause: unknown): { readonly code?: number; readonly error: string } {
  const code = jetStreamErrorCode(cause);
  const message = cause instanceof Error ? cause.message : String(cause);
  return { ...(code === undefined ? {} : { code }), error: message.slice(0, 300) };
}

export function jetStreamErrorCode(cause: unknown): number | undefined {
  if (typeof cause !== 'object' || cause === null) return undefined;
  const api = typeof Reflect.get(cause, 'apiError') === 'function' ? Reflect.get(cause, 'apiError').call(cause) : undefined;
  const apiCode = typeof api === 'object' && api !== null ? Reflect.get(api, 'err_code') : undefined;
  const code = Reflect.get(cause, 'code');
  return typeof apiCode === 'number' ? apiCode : typeof code === 'number' ? code : undefined;
}
function isStreamNotFound(cause: unknown): boolean {
  return jetStreamErrorCode(cause) === 10059 || (cause instanceof Error && /stream not found/iu.test(cause.message));
}
function isStreamNameInUse(cause: unknown): boolean {
  return jetStreamErrorCode(cause) === 10058 || (cause instanceof Error && /already in use/iu.test(cause.message));
}
