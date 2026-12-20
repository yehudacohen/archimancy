import { beforeEach, expect, it, vi } from 'vitest';
import { assertLocalHatchetDatabaseReady, localHatchetDatabaseFailureObservation } from '../src/local-hatchet-readiness.js';
import { createApplicationLocalHatchetArtifacts } from '../src/local-hatchet-artifacts.js';
import { withLocalHatchetArtifactFixture } from './fixtures/local-hatchet-private-artifacts.js';
const query = vi.hoisted(() => ({ unsafe: vi.fn(), end: vi.fn(), open: vi.fn() }));
vi.mock('postgres', () => ({ default: (options: unknown) => { query.open(options); return { unsafe: query.unsafe, end: query.end }; } }));
beforeEach(() => { query.unsafe.mockReset(); query.end.mockReset().mockResolvedValue(undefined); query.open.mockReset(); });
async function probe(cause: unknown, current = async () => {}) {
  return withLocalHatchetArtifactFixture(async input => {
    await createApplicationLocalHatchetArtifacts(input, async () => {});
    query.unsafe.mockRejectedValue(cause);
    return assertLocalHatchetDatabaseReady({ hostname: '127.0.0.1', port: 24567, database: 'hatchet', username: 'hatchet',
      artifactDirectory: input.directory, containerId: 'a'.repeat(64), maxConnections: 100 }, current);
  });
}
it.each([['ECONNRESET', 'connection-reset'], ['ECONNREFUSED', 'connection-refused'], ['CONNECT_TIMEOUT', 'timeout'],
  ['57014', 'timeout'], ['53300', 'sqlstate'], ['28P01', 'sqlstate'], ['EPIPE', 'connection-closed'], ['ABCDE', 'unknown']])(
  'retains only the classified operational SQL failure for %s', async (code, failureClass) => {
    const original = Object.assign(new Error('postgres://private-user:private-password@private-host secret payload'), { code });
    const failure = await probe(original).catch(error => error);
    expect(failure.message).toBe('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY'); expect(failure.cause).toBeUndefined();
    const observation = localHatchetDatabaseFailureObservation(failure);
    expect(observation).toMatchObject({ phase: 'operational-database', check: 'session-identity', failureClass, deadlineMs: 5000 });
    expect(observation?.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(observation?.sqlState).toBe(/^(?:28|53|57)/u.test(code) ? code : undefined);
    expect(JSON.stringify(observation)).not.toMatch(/private|postgres:|secret payload/u);
    expect(query.end).toHaveBeenCalledTimes(1); expect(query.open).toHaveBeenCalledWith(expect.objectContaining({ connection: { statement_timeout: 2000 }, max: 1 }));
  });
it('does not invoke a hostile code getter or confuse a forged diagnostic with source registration', async () => {
  let reads = 0; const original = Object.defineProperty(new Error('private'), 'code', { get() { reads++; throw Error('private getter'); } });
  const failure = await probe(original).catch(error => error);
  expect(reads).toBe(0); expect(localHatchetDatabaseFailureObservation(failure)?.failureClass).toBe('unknown');
  expect(localHatchetDatabaseFailureObservation(new Error('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY'))).toBeUndefined();
});
it('keeps a currentness failure exact and outside readiness classification', async () => {
  const lost = new Error('NEUTRAL_CLAIM_LOST');
  let checks = 0;
  await expect(probe(new Error('private'), async () => { if (++checks === 3) throw lost; })).rejects.toBe(lost);
  expect(query.open).not.toHaveBeenCalled(); expect(localHatchetDatabaseFailureObservation(lost)).toBeUndefined();
});

it('names a session identity mismatch without projecting the mismatched database settings', async () => withLocalHatchetArtifactFixture(async input => {
  await createApplicationLocalHatchetArtifacts(input, async () => {});
  query.unsafe.mockResolvedValue([{ database: 'foreign-private-database', username: 'foreign-private-user', max_connections: '100', timezone: 'UTC' }]);
  const failure = await assertLocalHatchetDatabaseReady({ hostname: '127.0.0.1', port: 24567, database: 'hatchet', username: 'hatchet',
    artifactDirectory: input.directory, containerId: 'a'.repeat(64), maxConnections: 100 }, async () => {}).catch(cause => cause);
  expect(localHatchetDatabaseFailureObservation(failure)).toMatchObject({ failureClass: 'session-mismatch' });
  expect(JSON.stringify(localHatchetDatabaseFailureObservation(failure))).not.toContain('foreign-private');
}));


it('loss during a pending SQL probe closes its own pool and joins retirement before exposing the claim failure', async () => withLocalHatchetArtifactFixture(async input => {
  await createApplicationLocalHatchetArtifacts(input, async () => {});
  const loss = new AbortController(), cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
  let entered = () => {}, closed = () => {}, rejectQuery: (cause: unknown) => void = () => {};
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const close = new Promise<void>(resolve => { closed = resolve; });
  query.unsafe.mockImplementation(() => new Promise((_, reject) => { rejectQuery = reject; entered(); }));
  query.end.mockImplementation(async (options: { timeout: number }) => {
    expect(options.timeout).toBe(0); rejectQuery(new Error('neutral ended connection')); await close;
  });
  let settled = false;
  const result = assertLocalHatchetDatabaseReady({ hostname: '127.0.0.1', port: 24567, database: 'hatchet', username: 'hatchet',
    artifactDirectory: input.directory, containerId: 'a'.repeat(64), maxConnections: 100 }, async () => {}, false, loss.signal);
  const outcome = result.catch(error => { settled = true; return error; });
  try {
    await waiting; loss.abort(cause);
    await vi.waitFor(() => expect(query.end).toHaveBeenCalledTimes(1));
    expect(settled).toBe(false);
    closed(); expect(await outcome).toBe(cause);
    expect(localHatchetDatabaseFailureObservation(cause)).toBeUndefined();
  } finally { closed(); await outcome; }
}));

it('a successful query cannot grant Ready when its owned connection retirement fails', async () => withLocalHatchetArtifactFixture(async input => {
  await createApplicationLocalHatchetArtifacts(input, async () => {});
  query.unsafe.mockResolvedValue([{ database: 'hatchet', username: 'hatchet', max_connections: '100', timezone: 'UTC' }]);
  query.end.mockRejectedValue(Object.assign(new Error('private connection detail'), { code: 'EPIPE' }));
  const failure = await assertLocalHatchetDatabaseReady({ hostname: '127.0.0.1', port: 24567, database: 'hatchet', username: 'hatchet',
    artifactDirectory: input.directory, containerId: 'a'.repeat(64), maxConnections: 100 }, async () => {}).catch(error => error);
  expect(failure.message).toBe('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY');
  expect(localHatchetDatabaseFailureObservation(failure)).toMatchObject({ failureClass: 'connection-closed' });
  expect(JSON.stringify(failure)).not.toContain('private');
}));
