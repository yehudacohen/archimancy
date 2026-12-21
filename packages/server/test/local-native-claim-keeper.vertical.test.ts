import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
const exec = promisify(execFile);

it('retains the exact real SQLite claim across a 35-second blocked parent loop without extending the 30-second TTL', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-native-keeper-'));
  try {
    const script = join(root, 'blocked-parent.mjs');
    const module = new URL('./local-native-atomic-operation-store.js', import.meta.resolve('@archimancy/server')).href;
    await writeFile(script, `import { openLocalNativeAtomicOperationStore } from ${JSON.stringify(module)};
const api = await openLocalNativeAtomicOperationStore(${JSON.stringify(join(root, 'state'))}, { application: 'neutral', operationId: 'development', apiOwner: 'private-owner-sentinel' });
try { const result = await api.withClaim('development', async claim => {
 await claim.assertCurrent(); const epoch = claim.epoch; const began = Date.now();
 Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 35000);
 await claim.assertCurrent();
 const revision = await claim.lease.commitRecord({ key: 'neutral.keepalive', expectedRevision: 0, value: { state: 'ready' }, requireEmptyDeployment: true });
 await claim.assertCurrent(); return { epoch, revision, blockedMs: Date.now() - began };
}); console.log(JSON.stringify(result)); }
catch (cause) { console.error(cause.message); process.exitCode = 1; }
finally { api.close(); }
`);
    const result = await exec(process.execPath, [script], { timeout: 65_000, maxBuffer: 64 * 1024 });
    const proof = JSON.parse(result.stdout.trim());
    expect(proof).toMatchObject({ epoch: 1, revision: 1 }); expect(proof.blockedMs).toBeGreaterThanOrEqual(35_000);
    expect(result.stderr).not.toContain('private-owner-sentinel');
    const receipt = process.env.ARCHIMANCY_NATIVE_KEEPER_RECEIPT;
    if (receipt) await writeFile(receipt, JSON.stringify({ ...proof, leaseTtlMs: 30000,
      scope: 'real emitted Node Worker and SQLite; parent loop blocked, no Docker/application resources' }, null, 2) + '\n');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);

it('never renews or commits an expired or superseded claim and never clears its successor', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-native-expiry-'));
  try {
    const script = join(root, 'expired.mjs');
    const keeperModule = new URL('./local-native-claim-keeper.js', import.meta.resolve('@archimancy/server')).href;
    const leaseModule = import.meta.resolve('@archimancy/deployment-alchemy/atomic-lease-store');
    const identityModule = import.meta.resolve('@archimancy/deployment-alchemy/operational-identity');
    await writeFile(script, `import { createLocalNativeClaimKeeper } from ${JSON.stringify(keeperModule)};
import { openApplicationAtomicLeaseStore } from ${JSON.stringify(leaseModule)};
import { applicationAlchemyOperationalIdentity } from ${JSON.stringify(identityModule)};
const root = ${JSON.stringify(join(root, 'state'))}; const keeper = await createLocalNativeClaimKeeper(root);
const store = await openApplicationAtomicLeaseStore(root); const identity = applicationAlchemyOperationalIdentity({ application: 'neutral', name: 'development' });
try { const claim = await store.acquire({ ...identity, owner: 'first', token: 'private-token-sentinel', now: Date.now(), ttlMs: 90 });
await keeper.activate(claim, 90, () => {}); await keeper.stop();
await new Promise(resolve => setTimeout(resolve, 120));
const expiredCurrent = await store.isCurrent(claim, Date.now()); const expiredRenew = await store.renew(claim, Date.now(), 90);
const commit = await store.commitRecord(claim, { key: 'neutral', expectedRevision: 0, value: {}, now: Date.now() });
const successor = await store.acquire({ ...identity, owner: 'second', token: 'successor-private-token', now: Date.now(), ttlMs: 1000 });
const staleRenew = await store.renew(claim, Date.now(), 90); const staleRelease = await store.release(claim);
console.log(JSON.stringify({ expiredCurrent, expiredRenew, committed: commit !== undefined, staleRenew, staleRelease,
 successorEpoch: successor.epoch, successorCurrent: await store.isCurrent(successor, Date.now()) })); await store.release(successor);
} finally { await keeper.stop(); store.close(); }
`);
    const result = await exec(process.execPath, [script], { timeout: 20_000, maxBuffer: 64 * 1024 });
    expect(JSON.parse(result.stdout.trim())).toEqual({ expiredCurrent: false, expiredRenew: false, committed: false,
      staleRenew: false, staleRelease: false, successorEpoch: 2, successorCurrent: true });
    expect(result.stderr).not.toContain('private-token');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);


it('an active keeper reports supersession and its stop leaves the successor claim intact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-native-successor-'));
  try {
    const script = join(root, 'superseded.mjs');
    const keeperModule = new URL('./local-native-claim-keeper.js', import.meta.resolve('@archimancy/server')).href;
    const leaseModule = import.meta.resolve('@archimancy/deployment-alchemy/atomic-lease-store');
    const identityModule = import.meta.resolve('@archimancy/deployment-alchemy/operational-identity');
    await writeFile(script, `import { createLocalNativeClaimKeeper } from ${JSON.stringify(keeperModule)};
import { openApplicationAtomicLeaseStore } from ${JSON.stringify(leaseModule)};
import { applicationAlchemyOperationalIdentity } from ${JSON.stringify(identityModule)};
const root = ${JSON.stringify(join(root, 'state'))}; const keeper = await createLocalNativeClaimKeeper(root);
const store = await openApplicationAtomicLeaseStore(root); const identity = applicationAlchemyOperationalIdentity({ application: 'neutral', name: 'development' });
try { const claim = await store.acquire({ ...identity, owner: 'first', token: 'private-token-sentinel', now: Date.now(), ttlMs: 300 });
let report; const failed = new Promise(resolve => { report = resolve; });
await keeper.activate(claim, 300, report); await store.release(claim);
const successor = await store.acquire({ ...identity, owner: 'second', token: 'successor-private-token', now: Date.now(), ttlMs: 3000 });
const failure = await failed; let heartbeatCode; try { await keeper.heartbeat(); } catch (cause) { heartbeatCode = cause.code; }
await keeper.stop();
console.log(JSON.stringify({ code: failure.code, check: failure.check, reason: failure.reason, heartbeatCode,
 successorEpoch: successor.epoch, successorCurrent: await store.isCurrent(successor, Date.now()) })); await store.release(successor);
} finally { await keeper.stop(); store.close(); }
`);
    const result = await exec(process.execPath, [script], { timeout: 10_000, maxBuffer: 64 * 1024 });
    expect(JSON.parse(result.stdout.trim())).toEqual({ code: 'LOCAL_NATIVE_OPERATION_CLAIM_LOST', check: 'heartbeat',
      reason: 'renew-refused', heartbeatCode: 'LOCAL_NATIVE_OPERATION_CLAIM_LOST', successorEpoch: 2, successorCurrent: true });
    expect(result.stderr).not.toContain('private-token');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 20_000);


it.each(['healthy', 'sub-threshold', 'blocked'])('qualifies the real emitted progress watchdog without changing claim expiry (%s)', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-native-progress-'));
  try {
    const script = join(root, 'progress.mjs');
    const keeperModule = new URL('./local-native-claim-keeper.js', import.meta.resolve('@archimancy/server')).href;
    const leaseModule = import.meta.resolve('@archimancy/deployment-alchemy/atomic-lease-store');
    const identityModule = import.meta.resolve('@archimancy/deployment-alchemy/operational-identity');
    await writeFile(script, `import { createLocalNativeClaimKeeper } from ${JSON.stringify(keeperModule)};
import { openApplicationAtomicLeaseStore } from ${JSON.stringify(leaseModule)};
import { applicationAlchemyOperationalIdentity } from ${JSON.stringify(identityModule)};
const root = ${JSON.stringify(join(root, 'state'))};
// Accelerated private host policy/TTL fixture; the separate default-TTL test still blocks 35s.
const keeper = await createLocalNativeClaimKeeper(root, { maximumParentStallMs: 1000 });
const store = await openApplicationAtomicLeaseStore(root); const identity = applicationAlchemyOperationalIdentity({ application: 'neutral', name: 'development' });
try { const claim = await store.acquire({ ...identity, owner: 'first', token: 'private-progress-token', now: Date.now(), ttlMs: 500 });
let failure; await keeper.activate(claim, 500, cause => { failure = cause; });
if (${JSON.stringify(mode)} !== 'blocked') {
 if (${JSON.stringify(mode)} === 'sub-threshold') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
 else await new Promise(resolve => setTimeout(resolve, 1500));
 await keeper.heartbeat();
 console.log(JSON.stringify({ current: await store.isCurrent(claim, Date.now()), failed: failure !== undefined }));
 await keeper.stop(); await store.release(claim);
} else {
 Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
 let refusal; try { await keeper.heartbeat(); } catch (cause) { refusal = cause; }
 await new Promise(resolve => setTimeout(resolve, 200));
 let repeated; try { await keeper.heartbeat(); } catch (cause) { repeated = cause; }
 await keeper.stop();
 const expired = !await store.isCurrent(claim, Date.now());
 const successor = await store.acquire({ ...identity, owner: 'second', token: 'private-successor-token', now: Date.now(), ttlMs: 3000 });
 const renewed = await store.renew(claim, Date.now(), 500);
 const committed = await store.commitRecord(claim, { key: 'neutral', expectedRevision: 0, value: {}, now: Date.now() });
 console.log(JSON.stringify({ code: refusal?.code ?? null, reason: refusal?.reason ?? null, check: refusal?.check ?? null,
  ageObserved: (refusal?.parentProgressAgeMs ?? 0) >= 300, stickyAfterResume: repeated?.reason === 'parent-progress-stalled', expired, renewed, committed: committed !== undefined,
  successorEpoch: successor?.epoch ?? null, successorCurrent: successor ? await store.isCurrent(successor, Date.now()) : false })); await store.release(successor ?? claim);
}
} finally { await keeper.stop(); store.close(); }
`);
    const result = await exec(process.execPath, [script], { timeout: 15_000, maxBuffer: 64 * 1024 });
    const proof = JSON.parse(result.stdout.trim());
    if (mode !== 'blocked') expect(proof).toEqual({ current: true, failed: false });
    else expect(proof).toEqual({ code: 'LOCAL_NATIVE_OPERATION_CLAIM_LOST', reason: 'parent-progress-stalled', check: 'parent-progress',
      ageObserved: true, stickyAfterResume: true, expired: true, renewed: false, committed: false, successorEpoch: 2, successorCurrent: true });
    expect(result.stderr).not.toContain('private-progress-token');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 25_000);


// Direct real source Worker avoids silently testing stale emitted worker bytes.
it.each(['node', 'bun'])('joins acknowledged source-worker shutdown on a real %s parent without releasing its claim', async runtime => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-keeper-runtime-stop-'));
  try {
    const script = join(root, 'stop.mjs');
    const workerModule = new URL('../src/local-native-claim-keeper-worker.ts', import.meta.url).href;
    const leaseModule = import.meta.resolve('@archimancy/deployment-alchemy/atomic-lease-store');
    const identityModule = import.meta.resolve('@archimancy/deployment-alchemy/operational-identity');
    await writeFile(script, `import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { openApplicationAtomicLeaseStore } from ${JSON.stringify(leaseModule)};
import { applicationAlchemyOperationalIdentity } from ${JSON.stringify(identityModule)};
const root = ${JSON.stringify(join(root, 'state'))}, store = await openApplicationAtomicLeaseStore(root);
const progress = new BigInt64Array(new SharedArrayBuffer(8)); Atomics.store(progress, 0, process.hrtime.bigint());
const worker = new Worker(new URL(${JSON.stringify(workerModule)}), { workerData: { root,
 parentProgress: progress.buffer, maximumParentStallMs: 1200000 }, execArgv: [], stdout: true, stderr: true });
worker.stdout?.resume(); worker.stderr?.resume(); let workerExited = false; const exited = once(worker, 'exit'); worker.on('exit', () => { workerExited = true; });
let claim, sequence = 0, exitTimer, readyResolve;
const ready = new Promise(resolve => { readyResolve = resolve; }), replies = new Map();
// Retain one handler: Bun can deliver renewed and reply in one message batch.
worker.on('message', message => {
 if (message.kind === 'ready') readyResolve();
 if (message.kind === 'reply') { const resolve = replies.get(message.id); replies.delete(message.id); resolve?.(message); }
});
const request = async (kind, extra = {}) => {
 const id = ++sequence, response = new Promise(resolve => replies.set(id, resolve));
 worker.postMessage({ kind, id, ...extra }); const message = await response;
 if (message.id !== id || message.ok !== true) throw new Error('NEUTRAL_WORKER_REPLY_INVALID');
};
try {
 await ready;
 claim = await store.acquire({ ...applicationAlchemyOperationalIdentity({ application: 'neutral', name: 'development' }),
   owner: 'neutral-owner', token: 'neutral-private-token', now: Date.now(), ttlMs: 30000 });
 await request('activate', { claim, ttlMs: 30000 }); await request('heartbeat'); await request('stop');
 const [code] = await Promise.race([exited, new Promise((_, reject) => { exitTimer = setTimeout(() => reject(new Error('NEUTRAL_WORKER_DID_NOT_EXIT')), 2000); })]);
 if (code !== 0) throw new Error('NEUTRAL_WORKER_EXIT_INVALID');
 console.log(JSON.stringify({ runtime: process.versions.bun ? 'bun' : 'node', acknowledgedStop: true,
   exitCode: code, parentAlive: true, claimStillCurrent: await store.isCurrent(claim, Date.now()) }));
} finally { clearTimeout(exitTimer); if (!workerExited) await worker.terminate(); else await exited; if (claim) await store.release(claim); store.close(); }
`);
    const executable = runtime === 'bun' ? process.env.BUN_EXECUTABLE ?? 'bun' : process.execPath;
    const result = await exec(executable, [...(runtime === 'bun' ? ['--no-env-file'] : []), script],
      { timeout: 15000, maxBuffer: 16 * 1024 });
    expect(JSON.parse(result.stdout)).toEqual({ runtime, acknowledgedStop: true, exitCode: 0, parentAlive: true, claimStillCurrent: true });
    expect(result.stderr).not.toContain('neutral-private-token');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 20000);

it('keeps the claim when renewals fail transiently under a held SQLite write lock, and still fences a takeover', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-native-busy-'));
  try {
    const script = join(root, 'busy.mjs');
    const keeperModule = new URL('./local-native-claim-keeper.js', import.meta.resolve('@archimancy/server')).href;
    const leaseModule = import.meta.resolve('@archimancy/deployment-alchemy/atomic-lease-store');
    const identityModule = import.meta.resolve('@archimancy/deployment-alchemy/operational-identity');
    const sqlModule = pathToFileURL(createRequire(fileURLToPath(leaseModule)).resolve('@libsql/client')).href;
    await writeFile(script, `import { createLocalNativeClaimKeeper } from ${JSON.stringify(keeperModule)};
import { openApplicationAtomicLeaseStore } from ${JSON.stringify(leaseModule)};
import { applicationAlchemyOperationalIdentity } from ${JSON.stringify(identityModule)};
import { createClient } from ${JSON.stringify(sqlModule)};
import { join } from 'node:path'; import { pathToFileURL } from 'node:url';
const root = ${JSON.stringify(join(root, 'state'))}; const keeper = await createLocalNativeClaimKeeper(root);
const store = await openApplicationAtomicLeaseStore(root); const identity = applicationAlchemyOperationalIdentity({ application: 'neutral', name: 'development' });
const other = createClient({ url: pathToFileURL(join(root, 'leases.sqlite3')).href });
try { const claim = await store.acquire({ ...identity, owner: 'first', token: 'private-token-sentinel', now: Date.now(), ttlMs: 9000 });
let failure; await keeper.activate(claim, 9000, cause => { failure = cause; });
// Another writer holds the database for longer than the store's busy timeout, so renewals throw meanwhile.
const held = await other.transaction('write'); await held.execute('CREATE TABLE IF NOT EXISTS neutral_writer(id INTEGER)');
const during = keeper.heartbeat(); await new Promise(resolve => setTimeout(resolve, 2500)); await held.rollback(); held.close(); other.close();
await during; await keeper.heartbeat();
const transient = { failure: failure?.code ?? null, current: await store.isCurrent(claim, Date.now()), retried: keeper.stats().renewRetries > 0 };
// A takeover (the row no longer holds this claim) still fences at the next renewal.
await store.release(claim);
const successor = await store.acquire({ ...identity, owner: 'second', token: 'successor-private-token', now: Date.now(), ttlMs: 9000 });
let takeoverCode; try { await keeper.heartbeat(); } catch (cause) { takeoverCode = cause.code; }
console.log(JSON.stringify({ ...transient, takeoverCode, successorCurrent: await store.isCurrent(successor, Date.now()) }));
await store.release(successor);
} finally { await keeper.stop().catch(() => {}); store.close(); }
`);
    const result = await exec(process.execPath, [script], { timeout: 30_000, maxBuffer: 64 * 1024 });
    expect(JSON.parse(result.stdout.trim())).toEqual({ failure: null, current: true, retried: true,
      takeoverCode: 'LOCAL_NATIVE_OPERATION_CLAIM_LOST', successorCurrent: true });
    expect(result.stderr).not.toContain('private-token');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 40_000);
