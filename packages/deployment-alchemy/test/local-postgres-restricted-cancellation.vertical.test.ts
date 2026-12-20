// Neutral restricted-readiness cancellation over real credential admission;
// inert driver controls query and close settlement. No live PostgreSQL is claimed.
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { beforeEach, expect, it, vi } from 'vitest';
import { createApplicationLocalPostgresArtifacts } from '../src/local-postgres-artifacts.js';
import { observeApplicationLocalPostgresRestrictedRuntime } from '../src/local-postgres-connection.js';

const row = { role: 'archimancy_runtime', database: 'archimancy', canLogin: true, superuser: false, bypassRls: false,
  createDb: false, createRole: false, replication: false, inherit: false, memberships: 0, rowSecurity: 'on' };
const state = vi.hoisted<{ opened: number; calls: number; ended: number[]; query(): Promise<unknown[]>;
  end(timeout: number): Promise<void>; onOpen(): void }>(() => ({ opened: 0, calls: 0, ended: [],
  query: async () => [], end: async () => {}, onOpen() {} }));
vi.mock('postgres', () => ({ default: () => {
  state.opened++; state.onOpen();
  const sql = async () => { state.calls++; return state.query(); };
  return Object.assign(sql, { end: async (options: { timeout: number }) => { state.ended.push(options.timeout); await state.end(options.timeout); } });
} }));
function deferred<T>() {
  let resolve: (value: T) => void = () => {}, reject: (cause: unknown) => void = () => {};
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'neutral-restricted-cancel-'));
  const artifactDirectory = join(root, 'database'); await createApplicationLocalPostgresArtifacts(artifactDirectory, 'archimancy_runtime');
  const input: Parameters<typeof observeApplicationLocalPostgresRestrictedRuntime>[0] = { artifactDirectory, hostname: '127.0.0.1', port: 25471 };
  return { root, input };
}
beforeEach(() => { state.opened = 0; state.calls = 0; state.ended = []; state.query = async () => [row]; state.end = async () => {}; state.onOpen = () => {}; });

it('refuses an already lost authority before endpoint reads, credentials or pool creation', async () => {
  const loss = new AbortController(), cause = new Error('neutral expired epoch'); loss.abort(cause);
  const endpoint: Parameters<typeof observeApplicationLocalPostgresRestrictedRuntime>[0] = { artifactDirectory: '', hostname: '127.0.0.1', port: 25471 };
  const input = new Proxy(endpoint, {
    get() { throw new Error('must not inspect a retired endpoint'); },
  });
  await expect(observeApplicationLocalPostgresRestrictedRuntime(input, loss.signal)).rejects.toBe(cause);
  expect(state.opened).toBe(0); expect(state.calls).toBe(0); expect(state.ended).toEqual([]);
});

it('interrupts the owned pool on loss but joins both the pending query and close before rejecting', async () => {
  const f = await fixture(), loss = new AbortController(), cause = new Error('neutral claim loss');
  const query = deferred<unknown[]>(), close = deferred<void>(); state.query = () => query.promise; state.end = () => close.promise;
  let settled = false;
  const result = observeApplicationLocalPostgresRestrictedRuntime(f.input, loss.signal).then(
    value => { settled = true; return value; }, error => { settled = true; return error; });
  try {
    await vi.waitFor(() => expect(state.calls).toBe(1)); loss.abort(cause);
    await vi.waitFor(() => expect(state.ended).toEqual([0]));
    expect(settled).toBe(false);
    query.reject(new Error('driver connection ended with secret fixture password'));
    await new Promise(resolve => setTimeout(resolve, 10)); expect(settled).toBe(false);
    close.resolve(); expect(await result).toBe(cause); expect(state.ended).toEqual([0]);
  } finally { query.resolve([row]); close.resolve(); await result; await rm(f.root, { recursive: true, force: true }); }
});

it('does not issue a restricted capability after loss while the successful query is retiring', async () => {
  const f = await fixture(), loss = new AbortController(), cause = new Error('neutral loss during retirement');
  const close = deferred<void>(); state.end = () => close.promise;
  const result = observeApplicationLocalPostgresRestrictedRuntime(f.input, loss.signal).catch(error => error);
  try {
    await vi.waitFor(() => expect(state.ended).toEqual([2])); loss.abort(cause); close.resolve();
    expect(await result).toBe(cause); expect(state.ended).toEqual([2]);
  } finally { close.resolve(); await result; await rm(f.root, { recursive: true, force: true }); }
});

it('preserves the authority cause and a sanitized failed-retirement outcome without driver secrets', async () => {
  const f = await fixture(), loss = new AbortController(), cause = new Error('neutral lost epoch');
  state.query = async () => { loss.abort(cause); throw new Error('postgres://fixture:private@localhost/db'); };
  state.end = async () => { throw new Error('fixture-private-retirement-secret'); };
  try {
    const result = await observeApplicationLocalPostgresRestrictedRuntime(f.input, loss.signal).catch(error => error);
    expect(result).toBeInstanceOf(AggregateError);
    if (!(result instanceof AggregateError)) throw new Error('Expected joined cancellation and retirement failure');
    expect(result.cause).toBe(cause); expect(result.errors[0]).toBe(cause);
    expect(result.errors[1]).toMatchObject({ message: 'LOCAL_POSTGRES_RESTRICTED_SQL_READINESS_INVALID', phase: 'close', cleanupFailed: true });
    expect(JSON.stringify(result)).not.toContain('private'); expect(String(result)).not.toContain('private');
    expect(state.ended).toEqual([0]);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('keeps normal restricted policy and refuses a successful query if retirement fails', async () => {
  const f = await fixture(); state.end = async () => { throw new Error('private-close-details'); };
  try {
    await expect(observeApplicationLocalPostgresRestrictedRuntime(f.input)).rejects.toMatchObject({
      message: 'LOCAL_POSTGRES_RESTRICTED_SQL_READINESS_INVALID', phase: 'close', cleanupFailed: true,
    });
    expect(state.ended).toEqual([2]);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('does not send SQL if loss arrives during pool construction after credential admission', async () => {
  const f = await fixture(), loss = new AbortController(), cause = new Error('neutral loss at pool creation');
  state.onOpen = () => loss.abort(cause);
  try {
    await expect(observeApplicationLocalPostgresRestrictedRuntime(f.input, loss.signal)).rejects.toBe(cause);
    expect(state.opened).toBe(1); expect(state.calls).toBe(0); expect(state.ended).toEqual([0]);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
