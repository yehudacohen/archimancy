import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
const exec = promisify(execFile);

// Run after the canonical build: both parent and Worker are the shipped modules.
it.each(['node', 'bun'])('joins the production keeper stop on a real %s parent', async runtime => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-production-keeper-stop-'));
  try {
    const script = join(root, 'stop.mjs');
    const keeperModule = new URL('../dist/local-native-claim-keeper.js', import.meta.url).href;
    const leaseModule = import.meta.resolve('@archimancy/deployment-alchemy/atomic-lease-store');
    const identityModule = import.meta.resolve('@archimancy/deployment-alchemy/operational-identity');
    await writeFile(script, `import { createLocalNativeClaimKeeper } from ${JSON.stringify(keeperModule)};
import { openApplicationAtomicLeaseStore } from ${JSON.stringify(leaseModule)};
import { applicationAlchemyOperationalIdentity } from ${JSON.stringify(identityModule)};
const root = ${JSON.stringify(join(root, 'state'))};
const store = await openApplicationAtomicLeaseStore(root), keeper = await createLocalNativeClaimKeeper(root);
let claim;
try {
 claim = await store.acquire({ ...applicationAlchemyOperationalIdentity({ application: 'neutral', name: 'development' }),
  owner: 'neutral-owner', token: 'neutral-private-token', now: Date.now(), ttlMs: 30000 });
 if (!claim) throw new Error('NEUTRAL_CLAIM_UNAVAILABLE');
 await keeper.activate(claim, 30000, () => {}); await keeper.heartbeat();
 const began = performance.now(); await keeper.stop();
 console.log(JSON.stringify({ runtime: process.versions.bun ? 'bun' : 'node', parentAlive: true,
  claimStillCurrent: await store.isCurrent(claim, Date.now()), elapsedMs: performance.now() - began }));
} finally { await keeper.stop(); if (claim) await store.release(claim); store.close(); }
`);
    const executable = runtime === 'bun' ? process.env.BUN_EXECUTABLE : process.execPath;
    if (!executable) throw new Error('BUN_EXECUTABLE is required for production keeper qualification');
    const result = await exec(executable, runtime === 'bun' ? ['--no-env-file', script] : [script], { timeout: 10_000, maxBuffer: 64 * 1024 });
    const proof = JSON.parse(result.stdout.trim());
    expect(proof).toMatchObject({ runtime, parentAlive: true, claimStillCurrent: true });
    expect(proof.elapsedMs).toBeLessThan(2000);
    expect(result.stderr).not.toContain('neutral-private-token');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 15_000);
