// Explicit neutral diagnostic, not a fallback from the isolated/native gate.
// It preserves the compiler Result in a private receipt; production IPC stays
// value-free. Requires a canonical build, an owned heavy claim and outer bound.
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { type BundlingObservation, withBundlingObservation } from '../src/bundling/observed-esbuild.js';
import { withCompilerEmissionConcurrency } from '../src/emission-settlement.js';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

async function assertClaim() {
  const file = process.env.ARCHIMANCY_M2_HEAVY_CLAIM_FILE, id = process.env.ARCHIMANCY_M2_HEAVY_CLAIM_ID,
    owner = process.env.ARCHIMANCY_M2_HEAVY_CLAIM_OWNER;
  if (!file || !id || !owner) throw new Error('NEUTRAL_M2_HEAVY_CLAIM_REQUIRED');
  const state = JSON.parse(await readFile(file, 'utf8'));
  if (state.active?.claimId !== id || state.active?.owner !== owner) throw new Error('NEUTRAL_M2_HEAVY_CLAIM_NOT_CURRENT');
}
it.runIf(process.env.ARCHIMANCY_M2_DIRECT_COMPILER_RESULT_GATE === '1')('records the real neutral compiler result without changing the isolated producer contract', async () => {
  await assertClaim();
  const receipt = process.env.ARCHIMANCY_M2_DIRECT_RESULT_RECEIPT;
  if (!receipt) throw new Error('NEUTRAL_M2_PRIVATE_RESULT_RECEIPT_REQUIRED');
  const parent = resolve('.archimancy-tmp'); await mkdir(parent, { recursive: true });
  const source = await mkdtemp(join(parent, 'neutral-query-direct-result-'));
  const output = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-direct-result-')));
  const start = performance.now(), observation = createCompilationObservation();
  const bundling: BundlingObservation[] = [];
  try {
    const entrypoint = join(source, 'application.ts');
    await cp(resolve('packages/compiler/test/fixtures/m2-query-gateway-source-update.ts'), entrypoint);
    await cp(resolve('packages/compiler/test/fixtures/query-reader-migrations'), join(source, 'query-reader-migrations'), { recursive: true });
    await assertClaim();
    const result = await observation.run(() => withBundlingObservation(row => { if (bundling.length < 64) bundling.push(row); },
      () => withCompilerEmissionConcurrency(4, () => compileTypeKroComposition({
      entrypoint, compositionName: 'composition', profile: 'local', configuration: {}, outDir: output,
      executionTarget: 'local', operationCatalogPolicy: 'development',
      artifactStorage: { retention: 'retained', retainedOutputBudgetBytes: 700 * 1024 * 1024 },
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true } },
    }))));
    // Only this maintained neutral fixture is admitted by the harness. Raw
    // messages never enter production IPC or a public observation. Limit bytes
    // even here and create the owner-selected receipt exclusively at mode0600.
    const message = result.ok ? undefined : Buffer.from(result.error.message, 'utf8').subarray(0, 4096).toString('utf8');
    const receiptValue = { status: result.ok ? 'emitted' : 'refused', phase: 'direct-neutral-compile-result',
      elapsedMs: performance.now() - start, compilation: observation.snapshot(), bundling, ...(result.ok ? {} : { code: result.error.code, message }),
      scope: 'Neutral direct Result only; not isolated IPC equivalence, reuse eligibility, API update or serving PID proof' };
    await writeFile(receipt, `${JSON.stringify(receiptValue, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    expect(result.ok, result.ok ? undefined : result.error.code).toBe(true);
  } finally { await rm(source, { recursive: true, force: true }); await rm(output, { recursive: true, force: true }); }
}, 240000);
