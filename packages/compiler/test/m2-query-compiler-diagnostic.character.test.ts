// Opt-in CP1 diagnostic over one fixed neutral authoring fixture. This runs
// compiler emission only: no Alchemy/provider effect, database, HTTP request,
// application process or nominal native issuance. Requires the canonical claim.
// The bounded Result message is private fixture evidence, never production IPC.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { resolveRetainedOutputBudgetBytes } from '../src/artifacts/storage.js';
import { withCompilerEmissionConcurrency } from '../src/emission-settlement.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

it.runIf(process.env.ARCHIMANCY_M2_COMPILER_DIAGNOSTIC === '1')('reports the fixed neutral full-compiler Result before isolated IPC redaction', async () => {
  const claimFile = process.env.ARCHIMANCY_M2_HEAVY_CLAIM_FILE;
  const claimId = process.env.ARCHIMANCY_M2_HEAVY_CLAIM_ID;
  const claimOwner = process.env.ARCHIMANCY_M2_HEAVY_CLAIM_OWNER;
  const receipt = process.env.ARCHIMANCY_M2_PRODUCER_RECEIPT;
  if (!claimFile || !claimId || !claimOwner || !receipt) throw new Error('NEUTRAL_M2_HEAVY_CLAIM_REQUIRED');
  const snapshot = JSON.parse(await readFile(claimFile, 'utf8'));
  if (snapshot.active?.claimId !== claimId || snapshot.active?.owner !== claimOwner) throw new Error('NEUTRAL_M2_HEAVY_CLAIM_NOT_CURRENT');
  const sourceParent = resolve('.archimancy-tmp'); await mkdir(sourceParent, { recursive: true });
  const sourceRoot = await mkdtemp(join(sourceParent, 'neutral-query-compiler-diagnostic-'));
  const root = await mkdtemp(join(tmpdir(), 'neutral-query-compiler-diagnostic-'));
  const entrypoint = join(sourceRoot, 'application.ts');
  const source = await readFile(resolve('packages/compiler/test/fixtures/m2-query-gateway-source-update.ts'), 'utf8');
  const started = performance.now();
  try {
    await writeFile(entrypoint, source, { mode: 0o600 });
    await cp(resolve('packages/compiler/test/fixtures/query-reader-migrations'), join(sourceRoot, 'query-reader-migrations'), { recursive: true });
    const result = await withCompilerEmissionConcurrency(4, () => compileTypeKroComposition({
      entrypoint, compositionName: 'composition', profile: 'local', configuration: {}, outDir: root,
      executionTarget: 'local', operationCatalogPolicy: 'development',
      artifactStorage: { retention: 'retained', retainedOutputBudgetBytes: resolveRetainedOutputBudgetBytes() },
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true } },
    }));
    await writeFile(receipt, JSON.stringify({ status: result.ok ? 'emitted' : 'refused', elapsedMs: performance.now() - started,
      ...(!result.ok ? { code: result.error.code, message: result.error.message.slice(0, 8192) } : {}),
      scope: 'Private fixed-neutral compiler Result only; not the isolated child context, native/currentness/serving qualification or production error disclosure.' }, null, 2), { mode: 0o600 });
    expect(result.ok).toBe(true);
  } finally { await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}, 180000);
