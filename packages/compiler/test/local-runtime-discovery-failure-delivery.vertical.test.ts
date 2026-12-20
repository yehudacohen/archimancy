// Neutral real SOURCE composition: owned scratch -> actual discovery Result ->
// actual emission catch/closed failure reply -> deferred sender -> scope close.
// Only the build and ambient footprint-view seams are inert. No authored module,
// SDK/native/API, child/Worker, emitted program or provider is executed.
import { mkdtemp, realpath, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { createLocalRuntimeOutputReuseLifetime } from '../src/pipeline/local-runtime-output-reuse.js';
import { snapshotLocalRuntimeCompilerEmissionDescriptor, localRuntimeCompilerBinding,
  LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, readLocalRuntimeCompilerProcessReply,
  type LocalRuntimeCompilerProcessReply,
} from '../src/pipeline/local-runtime-compiler-process.js';
import { openRuntimeDiscoveryRootReader, closeRuntimeDiscoveryRootReader } from '../src/pipeline/local-runtime-discovery-root.js';
import { withOriginalRuntimeDiscoveryReader, currentOriginalRuntimeDiscoveryWriter } from '../src/pipeline/local-runtime-discovery-scope.js';
import { discoverEntrypointExports } from '../src/pipeline/entrypoint-discovery.js';
import { withCompilerArtifactEmissionResult } from '../src/pipeline/compiler-emission-failure.js';
import { throwLocalRuntimeCompilerEmissionFailure } from '../src/application-containers/execution-file-diagnostic.js';
import { localRuntimeCompilerFailureReply, createLocalRuntimeCompilerReplyDelivery,
  isIssuedLocalRuntimeCompilerFailureDelivery,
} from '../src/pipeline/local-runtime-compiler-failure-reply.js';

const control = vi.hoisted(() => {
  const roots: string[] = [];
  return {
    roots,
    build: vi.fn(async (): Promise<never> => { throw new Error('BUNDLE_INVALID: token=NEUTRAL_AUTHORED_BUILD_ERROR'); }),
  };
});
vi.mock('../src/bundling/observed-esbuild.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/bundling/observed-esbuild.js')>(),
  build: control.build,
}));
vi.mock('../src/pipeline/local-dev-runtime-footprint-scope.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/pipeline/local-dev-runtime-footprint-scope.js')>(),
  localDevRuntimeFootprintScope: () => ({ mode: 'cold', roots: control.roots }),
}));

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-discovery-source-')));
  const owner = await createLocalRuntimeOutputReuseLifetime(join(root, 'output-placement'),
    'eligible-http-and-query', { maximumGenerations: 8, maximumStoredBytes: 8192,
      maximumPins: 8, inventory: { maximumEntries: 32, maximumBytes: 1024, maximumDepth: 1 } });
  const storage = owner.generations;
  if (!storage) throw new Error('MISSING_ORIGINAL_STORAGE');
  const allocation = await storage.allocate('a'.repeat(64));
  const input = await owner.prepareCompilerEmissionInput(snapshotLocalRuntimeCompilerEmissionDescriptor({
    entrypoint: '/private/tmp/neutral-never-loaded-authored-module.ts', compositionName: 'neutral', profile: 'Local',
    outDir: allocation.directory, sourceBundleDigest: `sha256:${'a'.repeat(64)}`,
    graphDigest: `sha256:${'b'.repeat(64)}`, sourcePlanDigest: `sha256:${'c'.repeat(64)}`,
    requirementsDigest: `sha256:${'d'.repeat(64)}`, expectedRuntimeSourceIdentity: `sha256:${'e'.repeat(64)}`,
    retainedOutputBudgetBytes: 1024, configurationEnvironment: {}, privateConfiguration: [],
    privateCredentialMetadata: [], captureRuntimeFootprint: true,
  }));
  if (!input.discoveryRoot) throw new Error('MISSING_DISCOVERY_ROOT');
  const reader = await openRuntimeDiscoveryRootReader(input.discoveryRoot, input.outDir);
  const request = Object.freeze({ apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION,
    nonce: 'f'.repeat(64), binding: localRuntimeCompilerBinding(input), input,
    timeBudgetMs: 1000, maximumGroupRssBytes: 1024 });
  return { owner, reader, input, request, directory: input.discoveryRoot.directory,
    close: async () => { control.roots = []; closeRuntimeDiscoveryRootReader(reader); await owner.close(); } };
}

it('delivers the actual closed authored-build failure only after the failed writer joins', async () => {
  const f = await fixture(); control.roots = [f.directory]; control.build.mockClear();
  const sent: LocalRuntimeCompilerProcessReply[] = [];
  try {
    const deliver = await withOriginalRuntimeDiscoveryReader(f.reader, async () => {
      // Run the actual discovery catch and actual emission-result error bridge.
      let discoveryCode: string | undefined;
      const compiled = await withCompilerArtifactEmissionResult(async () => {
        const found = await discoverEntrypointExports(f.input.entrypoint);
        if (found.ok) return found;
        discoveryCode = found.error.code;
        throw new Error(found.error.message);
      });
      if (compiled.ok) throw new Error('UNEXPECTED_COMPILER_SUCCESS');
      // Assertions stay OUTSIDE the production catch so they cannot be
      // swallowed and relabelled as the expected compiler failure.
      expect(discoveryCode).toBe('BUNDLE_INVALID');
      const reply = (() => {
        try { throwLocalRuntimeCompilerEmissionFailure(compiled.error); }
        catch (cause) { return localRuntimeCompilerFailureReply(cause, f.request); }
      })();
      expect(readLocalRuntimeCompilerProcessReply(reply, f.request)).toMatchObject({
        kind: 'result', ok: false, code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED',
        emissionFailure: { phase: 'artifact-emission', category: 'unknown', check: 'unknown' },
      });
      const writer = await currentOriginalRuntimeDiscoveryWriter();
      if (!writer) throw new Error('MISSING_REAL_SCOPE_WRITER');
      expect(writer.observation()).toMatchObject({ failed: true, pending: false });
      return createLocalRuntimeCompilerReplyDelivery(reply, () => { sent.push(reply); });
    });
    // Returning a negative sender is not sending or successful discovery.
    expect(sent).toEqual([]);
    expect(await currentOriginalRuntimeDiscoveryWriter()).toBeUndefined();
    expect(control.build).toHaveBeenCalledTimes(1);
    expect(isIssuedLocalRuntimeCompilerFailureDelivery(deliver)).toBe(true);
    deliver();
    expect(sent).toHaveLength(1);
    // The private compiler reply preserves the diagnostic code but redacts credentials.
    expect(sent[0]).toMatchObject({ emissionFailure: { cause: {
      code: 'BUNDLE_INVALID', message: 'BUNDLE_INVALID: token=<redacted>',
    } } });
    expect(JSON.stringify(sent[0])).not.toContain('NEUTRAL_AUTHORED_BUILD_ERROR');
    expect(() => deliver()).toThrow('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED');
    expect(sent).toHaveLength(1);
    // Failure kept the counted empty directory, not an importable body.
    const dirs = await readdir(f.directory); expect(dirs).toHaveLength(1);
    const dir = dirs[0]; if (!dir) throw new Error('MISSING_RETAINED_FAILED_DIRECTORY');
    expect(await readdir(join(f.directory, dir))).toEqual([]);
  } finally { await f.close(); }
});

it('a copied closed failure reply cannot label a sender or bypass failed-writer retirement', async () => {
  const f = await fixture(); let sent = 0;
  try {
    const reply = localRuntimeCompilerFailureReply(new Error('NEUTRAL_EXPECTED_ERROR'), f.request);
    const copied = Object.freeze({ ...reply });
    const sender = createLocalRuntimeCompilerReplyDelivery(copied, () => { sent++; });
    expect(isIssuedLocalRuntimeCompilerFailureDelivery(sender)).toBe(false);
    await expect(withOriginalRuntimeDiscoveryReader(f.reader, async () => {
      const writer = await currentOriginalRuntimeDiscoveryWriter();
      if (!writer) throw new Error('MISSING_REAL_SCOPE_WRITER');
      await writer.build(async () => { throw new Error('NEUTRAL_EXPECTED_ERROR'); }).catch(() => {});
      return sender;
    })).rejects.toThrow('UNISSUED');
    expect(sent).toBe(0);
  } finally { await f.close(); }
});

it('a positive reply sender cannot turn failed discovery into scope success', async () => {
  const f = await fixture(); let sent = 0;
  try {
    const reply: LocalRuntimeCompilerProcessReply = {
      apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, nonce: f.request.nonce, binding: f.request.binding,
      kind: 'result', ok: true, result: { manifestJsonPath: '/private/tmp/neutral-never-created-manifest.json',
        manifestDigest: `sha256:${'1'.repeat(64)}`, consumedWeb: false, privateConfigurationFiles: [],
        privateCredentialRegistrations: [], capturedHostMembers: [] },
    };
    const sender = createLocalRuntimeCompilerReplyDelivery(reply, () => { sent++; });
    expect(isIssuedLocalRuntimeCompilerFailureDelivery(sender)).toBe(false);
    await expect(withOriginalRuntimeDiscoveryReader(f.reader, async () => {
      const writer = await currentOriginalRuntimeDiscoveryWriter();
      if (!writer) throw new Error('MISSING_REAL_SCOPE_WRITER');
      await writer.build(async () => { throw new Error('NEUTRAL_EXPECTED_ERROR'); }).catch(() => {});
      return sender;
    })).rejects.toThrow('UNISSUED');
    expect(sent).toBe(0);
  } finally { await f.close(); }
});

it('a failed transport consumes its negative sender without a resend or positive grant', async () => {
  const f = await fixture(); let attempts = 0;
  try {
    const reply = localRuntimeCompilerFailureReply(new Error('NEUTRAL_EXPECTED_ERROR'), f.request);
    const sender = createLocalRuntimeCompilerReplyDelivery(reply, () => {
      attempts++; throw new Error('NEUTRAL_TRANSPORT_REFUSED');
    });
    expect(() => sender()).toThrow('NEUTRAL_TRANSPORT_REFUSED');
    expect(() => sender()).toThrow('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED');
    expect(attempts).toBe(1);
  } finally { await f.close(); }
});
