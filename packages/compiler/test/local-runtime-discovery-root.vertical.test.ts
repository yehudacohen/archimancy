import { app, applicationGraphFor } from '@archimancy/archimancy';
import type { ApplicationGraph } from '@archimancy/core';
import { serializeApplicationCallback, durableApplicationCallbackLocation } from '../../archimancy/src/application-callback.js';
import { localRuntimeGraphFingerprint, firstLocalRuntimeGraphMismatch } from '../src/pipeline/local-runtime-graph-reproof.js';
// All real IO is inside newly
// created neutral roots; retain fixtures and original evidence, no cleanup.
// No generated code import/eval, compiler process, SDK/native API or provider.
import type { BuildResult } from 'esbuild';
import { mkdir, mkdtemp, readFile, readdir, realpath, chmod, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { createLocalRuntimeOutputReuseLifetime } from '../src/pipeline/local-runtime-output-reuse.js';
import { LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, localRuntimeCompilerBinding,
  readLocalRuntimeCompilerProcessRequest, snapshotLocalRuntimeCompilerEmissionDescriptor,
} from '../src/pipeline/local-runtime-compiler-process.js';
import {
  assertAllocatedLocalRuntimeGenerationWritable,
  assertAllocatedLocalRuntimeGenerationCurrent,
} from '../src/pipeline/local-runtime-generation-directory.js';
import {
  assertOriginalInputRuntimeDiscoveryRoot, createRuntimeDiscoveryRootPreparation,
  openRuntimeDiscoveryRootReader, closeRuntimeDiscoveryRootReader,
  currentRuntimeDiscoveryRootReader, snapshotRuntimeDiscoveryRoot,
} from '../src/pipeline/local-runtime-discovery-root.js';
import { localDevQueryProcessBoot, readLocalDevQueryProcessBoot } from '../src/pipeline/local-dev-query-process-protocol.js';
import { createRuntimeDiscoveryOutputWriter } from '../src/pipeline/local-runtime-discovery-output.js';
import {
  withOriginalRuntimeDiscoveryReader, currentOriginalRuntimeDiscoveryDirectory,
  currentOriginalRuntimeDiscoveryWriter,
} from '../src/pipeline/local-runtime-discovery-scope.js';
import {
  discoveryTemporaryRootOverride, withDiscoveryTemporaryRoot,
} from '../src/pipeline/entrypoint-discovery-cleanup.js';

const faults = vi.hoisted<{ prefix: string; kind: 'sync' | 'close' | undefined }>(() => ({
  prefix: '', kind: undefined,
}));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const path = String(args[0]), kind = faults.kind;
      if (kind && faults.prefix && path.startsWith(`${faults.prefix}/`)
        && path.endsWith('/entrypoint.mjs')) {
        if (kind === 'sync') {
          const original = handle.sync.bind(handle);
          handle.sync = async () => { await original(); throw new Error('NEUTRAL_FULL_BODY_THEN_SYNC_ERROR'); };
        } else {
          const original = handle.close.bind(handle);
          handle.close = async () => { await original(); throw new Error('NEUTRAL_FULL_BODY_THEN_CLOSE_ERROR'); };
        }
      }
      return handle;
    },
  };
});

const inventory = () => ({ maximumEntries: 32, maximumBytes: 1024, maximumDepth: 1 });
const policy = () => ({ maximumGenerations: 8, maximumStoredBytes: 8192, maximumPins: 8, inventory: inventory() });
function input(outDir: string) {
  return snapshotLocalRuntimeCompilerEmissionDescriptor({
    entrypoint: '/private/tmp/neutral-never-evaluated-source.ts',
    compositionName: 'neutral', profile: 'Local', outDir,
    sourceBundleDigest: `sha256:${'a'.repeat(64)}`,
    graphDigest: `sha256:${'b'.repeat(64)}`,
    sourcePlanDigest: `sha256:${'c'.repeat(64)}`,
    requirementsDigest: `sha256:${'d'.repeat(64)}`,
    expectedRuntimeSourceIdentity: `sha256:${'e'.repeat(64)}`,
    retainedOutputBudgetBytes: 1024, configurationEnvironment: {},
    privateConfiguration: [], privateCredentialMetadata: [], captureRuntimeFootprint: true,
  });
}
function result(file: string, body = 'export const neutral = 1;'): BuildResult {
  return { errors: [], warnings: [], metafile: undefined, mangleCache: undefined, outputFiles: [{
    path: file, contents: Buffer.from(body), hash: 'neutral-only',
    get text(): string { throw new Error('OUTPUT_TEXT_GETTER_MUST_NOT_RUN'); },
  }] };
}
async function fixture(supplied = policy()) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-discovery-source-')));
  const owner = await createLocalRuntimeOutputReuseLifetime(join(root, 'output-placement'),
    'eligible-http-and-query', supplied);
  const storage = owner.generations;
  if (!storage) throw new Error('MISSING_ORIGINAL_STORAGE');
  const allocation = await storage.allocate('a'.repeat(64));
  return { root, owner, storage, allocation, close: () => owner.close() };
}
async function prepared(supplied = policy()) {
  const f = await fixture(supplied), bound = await f.owner.prepareCompilerEmissionInput(input(f.allocation.directory));
  const descriptor = bound.discoveryRoot;
  if (!descriptor) throw new Error('MISSING_BOUND_DISCOVERY_ROLE');
  const reader = await openRuntimeDiscoveryRootReader(descriptor, bound.outDir);
  return { ...f, bound, descriptor, reader, close: async () => {
    closeRuntimeDiscoveryRootReader(reader); await f.close();
  } };
}

it('reserves one original generation/full byte budget and retains the SAME root in the next original input', async () => {
  const f = await prepared();
  try {
    expect(f.storage.observation()).toMatchObject({
      allocatedGenerations: 2, completedGenerations: 0, chargedBytes: 2048,
    });
    await assertOriginalInputRuntimeDiscoveryRoot(f.bound, f.descriptor, f.bound.outDir);
    const next = await f.storage.allocate('b'.repeat(64));
    const { captureRuntimeFootprint, ...ordinary } = f.bound; void captureRuntimeFootprint;
    const selected = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...ordinary, outDir: next.directory });
    const warm = await f.owner.prepareCompilerEmissionInput(selected);
    expect(warm.discoveryRoot).toEqual(f.descriptor);
    await assertOriginalInputRuntimeDiscoveryRoot(warm, warm.discoveryRoot, warm.outDir);
    expect(f.storage.observation()).toMatchObject({ allocatedGenerations: 3, chargedBytes: 3072 });
  } finally { await f.close(); }
});

it('rejects a copied input BEFORE reading any supplied descriptor getter', async () => {
  const f = await prepared(); let gets = 0;
  try {
    const copied = snapshotLocalRuntimeCompilerEmissionDescriptor(JSON.parse(JSON.stringify(f.bound)));
    const hostile = Object.defineProperty({}, 'kind', { enumerable: true, get() { gets++; throw new Error('NO_GET'); } });
    await expect(assertOriginalInputRuntimeDiscoveryRoot(copied, hostile, f.bound.outDir)).rejects.toThrow('UNISSUED');
    expect(gets).toBe(0);
    await expect(assertOriginalInputRuntimeDiscoveryRoot(copied, f.descriptor, f.bound.outDir)).rejects.toThrow('UNISSUED');
  } finally { await f.close(); }
});

it('the actual warm boot encoder/decoder copies DATA but does not transfer the original parent grant', async () => {
  const f = await prepared();
  try {
    const boot = localDevQueryProcessBoot(f.bound, {
      modulePath: '/private/tmp/neutral-never-evaluated-source.ts',
      baselineSource: 'export const neutral = 1;', queryNodeId: 'neutral-query',
    }, 'f'.repeat(64), { timeBudgetMs: 1000, maximumGroupRssBytes: 1024 });
    const decoded = readLocalDevQueryProcessBoot(JSON.parse(JSON.stringify(boot)));
    if (!decoded) throw new Error('ACTUAL_BOOT_ROUNDTRIP_REFUSED');
    expect(decoded.input.discoveryRoot).toEqual(f.descriptor);
    expect(decoded.input).not.toBe(f.bound);
    await expect(assertOriginalInputRuntimeDiscoveryRoot(
      boot.input, boot.input.discoveryRoot, boot.input.outDir,
    )).rejects.toThrow('UNISSUED');
    await expect(assertOriginalInputRuntimeDiscoveryRoot(
      decoded.input, decoded.input.discoveryRoot, decoded.input.outDir,
    )).rejects.toThrow('UNISSUED');
    await assertOriginalInputRuntimeDiscoveryRoot(f.bound, f.descriptor, f.bound.outDir);
  } finally { await f.close(); }
});

it('the real cold decoder binds scratch fields and never transfers a parent grant', async () => {
  const f = await prepared();
  try {
    const request = { apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION,
      nonce: '1'.repeat(64), binding: localRuntimeCompilerBinding(f.bound),
      input: f.bound, timeBudgetMs: 1000, maximumGroupRssBytes: 1024 };
    const decoded = readLocalRuntimeCompilerProcessRequest(request);
    if (!decoded) throw new Error('ACTUAL_COLD_ROUNDTRIP_REFUSED');
    expect(decoded.input.discoveryRoot).toEqual(f.descriptor);
    await expect(assertOriginalInputRuntimeDiscoveryRoot(
      decoded.input, decoded.input.discoveryRoot, decoded.input.outDir,
    )).rejects.toThrow('UNISSUED');
    expect(readLocalRuntimeCompilerProcessRequest({ ...request, input: {
      ...f.bound, discoveryRoot: { ...f.descriptor, inventory: {
        ...f.descriptor.inventory, maximumBytes: 1025,
      } },
    } })).toBeUndefined();
    await assertOriginalInputRuntimeDiscoveryRoot(f.bound, f.descriptor, f.bound.outDir);
  } finally { await f.close(); }
});

it('a zero discovery-directory depth budget refuses before build and filesystem publication', async () => {
  const supplied = policy(); supplied.inventory.maximumDepth = 0;
  const f = await prepared(supplied), writer = createRuntimeDiscoveryOutputWriter(f.reader, f.descriptor.inventory);
  let called = false;
  try {
    await expect(writer.build(async path => { called = true; return result(path); })).rejects.toThrow('BUDGET_EXCEEDED');
    expect(called).toBe(false);
    expect(await readdir(f.descriptor.directory)).toEqual([]);
  } finally { await writer.close(); await f.close(); }
});

it('does not reinterpret a forged quota or the scratch allocation as a runtime output', async () => {
  const f = await prepared();
  try {
    await expect(assertOriginalInputRuntimeDiscoveryRoot(f.bound,
      { ...f.descriptor, inventory: { ...f.descriptor.inventory, maximumBytes: 999999 } },
      f.bound.outDir)).rejects.toThrow('UNISSUED');
    await expect(f.owner.prepareCompilerEmissionInput(
      snapshotLocalRuntimeCompilerEmissionDescriptor({ ...f.bound, outDir: f.descriptor.directory }),
    )).rejects.toThrow('UNISSUED');
  } finally { await f.close(); }
});

it('captures host inventory before the first await, then freezes its retained reader DATA', async () => {
  const supplied = policy(), root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-discovery-source-')));
  // Invoke the ORIGINAL issuer before changing the same caller object. Its
  // synchronous snapshot must precede publisher acquisition's first await.
  const opening = createLocalRuntimeOutputReuseLifetime(join(root, 'output-placement'),
    'eligible-http-and-query', supplied);
  supplied.inventory.maximumBytes = 99999;
  const owner = await opening;
  let reader: Awaited<ReturnType<typeof openRuntimeDiscoveryRootReader>> | undefined;
  try {
    const storage = owner.generations;
    if (!storage) throw new Error('MISSING_ORIGINAL_STORAGE');
    const allocation = await storage.allocate('a'.repeat(64));
    const bound = await owner.prepareCompilerEmissionInput(input(allocation.directory));
    const descriptor = bound.discoveryRoot;
    if (!descriptor) throw new Error('MISSING_BOUND_DISCOVERY_ROLE');
    reader = await openRuntimeDiscoveryRootReader(descriptor, bound.outDir);
    expect(descriptor.inventory.maximumBytes).toBe(1024);
    expect(storage.observation().chargedBytes).toBe(2048);
    expect(Object.isFrozen(descriptor.inventory)).toBe(true);
    expect(snapshotRuntimeDiscoveryRoot(descriptor)).toEqual(descriptor);
    let gets = 0;
    const getter = { ...descriptor, get inventory() { gets++; throw new Error('NO_POLICY_GET'); } };
    expect(() => snapshotRuntimeDiscoveryRoot(getter)).toThrow('UNISSUED');
    expect(gets).toBe(0);
  } finally {
    if (reader) closeRuntimeDiscoveryRootReader(reader);
    await owner.close();
  }
});

it('a storage count refusal is sticky and cannot allocate a fresh root on a second preparation', async () => {
  const f = await fixture({ ...policy(), maximumGenerations: 1 });
  try {
    const value = input(f.allocation.directory);
    await expect(f.owner.prepareCompilerEmissionInput(value)).rejects.toThrow('RETENTION_BUDGET_EXCEEDED');
    const count = f.storage.observation().generationCountRefusals;
    await expect(f.owner.prepareCompilerEmissionInput(value)).rejects.toThrow('RETENTION_BUDGET_EXCEEDED');
    expect(f.storage.observation().generationCountRefusals).toBe(count);
    expect(f.storage.observation().allocatedGenerations).toBe(1);
  } finally { await f.close(); }
});

it('absent retention preserves the legacy input and refuses injected private-root DATA', async () => {
  const f = await prepared();
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-discovery-legacy-')));
  const plain = await createLocalRuntimeOutputReuseLifetime(join(root, 'output-placement'));
  try {
    expect((await plain.prepareCompilerEmissionInput(input('/private/tmp/neutral-unused-out'))).discoveryRoot).toBeUndefined();
    await expect(plain.prepareCompilerEmissionInput(f.bound)).rejects.toThrow('UNISSUED');
  } finally { await plain.close(); await f.close(); }
});

it('original pending-allocation negative proof rejects copies and wrong key without a fabricated completion', async () => {
  const f = await fixture();
  try {
    await assertAllocatedLocalRuntimeGenerationWritable(f.allocation, 'a'.repeat(64), f.allocation.directory);
    await expect(assertAllocatedLocalRuntimeGenerationWritable(
      { directory: f.allocation.directory }, 'a'.repeat(64), f.allocation.directory,
    )).rejects.toThrow('GENERATION_DIRECTORY_INVALID');
    await expect(assertAllocatedLocalRuntimeGenerationWritable(
      f.allocation, 'b'.repeat(64), f.allocation.directory,
    )).rejects.toThrow('GENERATION_DIRECTORY_INVALID');
    await assertAllocatedLocalRuntimeGenerationCurrent(f.allocation);
  } finally { await f.close(); }
});

it('no structural directory DATA can replace a genuine storage reservation', async () => {
  const f = await fixture(); let attempts = 0;
  const prep = createRuntimeDiscoveryRootPreparation(f.root, inventory(), async () => {
    attempts++; return { directory: '/private/tmp/neutral-never-opened-runtime' };
  }, async () => {});
  try {
    await expect(prep.prepare()).rejects.toThrow('GENERATION_DIRECTORY_INVALID');
    await expect(prep.prepare()).rejects.toThrow('GENERATION_DIRECTORY_INVALID');
    expect(attempts).toBe(1);
  } finally { await prep.close(); await f.close(); }
});

it('close before a queued original input prevents a later positive binding', async () => {
  const f = await fixture(), pending = f.owner.prepareCompilerEmissionInput(input(f.allocation.directory));
  const rejected = expect(pending).rejects.toThrow('UNISSUED');
  await f.close(); await rejected;
});

it('the old string-only discovery ALS cannot create an owned retained reader/writer', async () => {
  await withDiscoveryTemporaryRoot('/private/tmp/neutral-not-a-grant', async () => {
    expect(await currentOriginalRuntimeDiscoveryDirectory()).toBeUndefined();
    expect(await currentOriginalRuntimeDiscoveryWriter()).toBeUndefined();
  });
});

it('one genuine reader scope publishes neutral bytes once and retains them after scope close', async () => {
  const f = await prepared(); let file = '';
  try {
    await withOriginalRuntimeDiscoveryReader(f.reader, async () => {
      expect(discoveryTemporaryRootOverride()).toBe(f.descriptor.directory);
      const writer = await currentOriginalRuntimeDiscoveryWriter();
      if (!writer) throw new Error('NO_SCOPE_WRITER');
      const built = await writer.build(async path => result(path));
      file = built.file;
      expect(await readFile(file, 'utf8')).toBe('export const neutral = 1;');
    });
    expect(await currentOriginalRuntimeDiscoveryWriter()).toBeUndefined();
    expect(await readFile(file, 'utf8')).toBe('export const neutral = 1;');
  } finally { await f.close(); }
});

it('byte-only reproof creates no file/directory and repeats under identical metadata', async () => {
  const f = await prepared(), writer = createRuntimeDiscoveryOutputWriter(f.reader, f.descriptor.inventory);
  try {
    const built = await writer.build(async path => result(path));
    const before = await readdir(f.descriptor.directory);
    for (let i = 0; i < 3; i++) {
      const bytes = await writer.reprove(async path => result(path));
      expect(Buffer.from(bytes).toString()).toBe('export const neutral = 1;');
    }
    expect(await readdir(f.descriptor.directory)).toEqual(before);
    expect(await readFile(built.file, 'utf8')).toBe('export const neutral = 1;');
  } finally { await writer.close(); await f.close(); }
});

it('whole-root byte capacity includes earlier cold files and failed writes stay sticky', async () => {
  const f = await prepared(), writer = createRuntimeDiscoveryOutputWriter(f.reader, f.descriptor.inventory);
  try {
    await writer.build(async path => result(path, 'x'.repeat(800)));
    await expect(writer.build(async path => result(path, 'y'.repeat(225)))).rejects.toThrow('BUDGET_EXCEEDED');
    const before = await readdir(f.descriptor.directory);
    await expect(writer.build(async path => result(path, 'ok'))).rejects.toThrow('UNISSUED');
    expect(await readdir(f.descriptor.directory)).toEqual(before);
    expect(writer.observation().failed).toBe(true);
  } finally { await writer.close(); await f.close(); }
});

it('entry capacity counts directory and file before creating another directory', async () => {
  const supplied = policy(); supplied.inventory.maximumEntries = 2;
  const f = await prepared(supplied), writer = createRuntimeDiscoveryOutputWriter(f.reader, f.descriptor.inventory);
  try {
    await writer.build(async path => result(path));
    const before = await readdir(f.descriptor.directory);
    await expect(writer.build(async path => result(path))).rejects.toThrow('BUDGET_EXCEEDED');
    expect(await readdir(f.descriptor.directory)).toEqual(before);
  } finally { await writer.close(); await f.close(); }
});

const writeFailureKinds: readonly ('sync' | 'close')[] = ['sync', 'close'];
for (const kind of writeFailureKinds) it(`complete neutral bytes then ${kind} error cannot publish success`, async () => {
  const f = await prepared(), writer = createRuntimeDiscoveryOutputWriter(f.reader, f.descriptor.inventory);
  let file = ''; faults.prefix = f.descriptor.directory; faults.kind = kind;
  try {
    await expect(writer.build(async path => { file = path; return result(path); })).rejects.toThrow('LOCAL_RUNTIME_DISCOVERY_ROOT_UNISSUED');
    expect(writer.observation().failed).toBe(true);
    expect(await readFile(file, 'utf8')).toBe('export const neutral = 1;');
    const before = await readdir(f.descriptor.directory);
    faults.kind = undefined;
    await expect(writer.build(async path => result(path))).rejects.toThrow('UNISSUED');
    expect(await readdir(f.descriptor.directory)).toEqual(before);
  } finally { faults.kind = undefined; faults.prefix = ''; await writer.close(); await f.close(); }
});

it('a symlink role member refuses before a next bundle can be built', async () => {
  const f = await prepared(), writer = createRuntimeDiscoveryOutputWriter(f.reader, f.descriptor.inventory);
  let called = false;
  try {
    await mkdir(join(f.descriptor.directory, '.archimancy-tmp-discovery-testaa'), { mode: 0o700 });
    await symlink('/private/tmp/neutral-target-never-opened',
      join(f.descriptor.directory, '.archimancy-tmp-discovery-testaa', 'entrypoint.mjs'));
    await expect(writer.build(async path => { called = true; return result(path); })).rejects.toThrow('UNISSUED');
    expect(called).toBe(false);
  } finally { await writer.close(); await f.close(); }
});

it('a changed generated-file permission cannot be hidden by unchanged counts/lengths', async () => {
  const f = await prepared(), writer = createRuntimeDiscoveryOutputWriter(f.reader, f.descriptor.inventory);
  let called = false;
  try {
    const built = await writer.build(async path => result(path));
    await chmod(built.file, 0o666);
    await expect(writer.reprove(async path => { called = true; return result(path); })).rejects.toThrow('UNISSUED');
    expect(called).toBe(false);
  } finally { await writer.close(); await f.close(); }
});

it('a pending build cannot issue a result after writer retirement starts', async () => {
  const f = await prepared(), writer = createRuntimeDiscoveryOutputWriter(f.reader, f.descriptor.inventory);
  let entered: () => void = () => {}, deliver: () => void = () => {};
  const started = new Promise<void>(resolve => { entered = resolve; });
  const finish = new Promise<void>(resolve => { deliver = resolve; });
  const task = writer.build(async file => { entered(); await finish; return result(file); });
  const rejected = expect(task).rejects.toThrow('UNISSUED');
  try {
    await started; const closing = writer.close(); deliver();
    await rejected; await closing;
    expect(writer.observation()).toMatchObject({ state: 'closed', failed: true, pending: false });
  } finally { deliver(); await writer.close(); await f.close(); }
});

it('a callback cannot swallow a writer failure and return positive scope completion', async () => {
  const f = await prepared();
  try {
    await expect(withOriginalRuntimeDiscoveryReader(f.reader, async () => {
      const writer = await currentOriginalRuntimeDiscoveryWriter();
      if (!writer) throw new Error('MISSING_SCOPE_WRITER');
      try { await writer.build(async () => { throw new Error('NEUTRAL_EXPECTED_BUILD_REFUSAL'); }); }
      catch { /* Actual failed operation remains latched despite caller handling. */ }
      return 'MUST_NOT_BE_PUBLISHED';
    })).rejects.toThrow('UNISSUED');
    expect(await currentOriginalRuntimeDiscoveryWriter()).toBeUndefined();
  } finally { await f.close(); }
});

it('scope return joins an accidentally unawaited writer and refuses its late positive result', async () => {
  const f = await prepared();
  let entered: () => void = () => {}, deliver: () => void = () => {};
  const started = new Promise<void>(resolve => { entered = resolve; });
  const finish = new Promise<void>(resolve => { deliver = resolve; });
  let pending: Promise<unknown> | undefined;
  let scopedWriter: Awaited<ReturnType<typeof currentOriginalRuntimeDiscoveryWriter>>;
  const scope = withOriginalRuntimeDiscoveryReader(f.reader, async () => {
    scopedWriter = await currentOriginalRuntimeDiscoveryWriter();
    if (!scopedWriter) throw new Error('MISSING_SCOPE_WRITER');
    pending = scopedWriter.build(async file => { entered(); await finish; return result(file); });
    void pending.catch(() => {});
    // The build is definitely inside the callback before scope return begins.
    // It remains blocked until the outside test observes actual writer closing.
    await started;
    return 'MUST_NOT_BE_PUBLISHED';
  });
  const rejected = expect(scope).rejects.toThrow('UNISSUED');
  try {
    await started;
    const deadline = performance.now() + 1000;
    while (scopedWriter?.observation().state !== 'closing') {
      if (performance.now() >= deadline) throw new Error('SCOPE_CLOSE_WAS_NOT_OBSERVED');
      await new Promise<void>(resolve => setTimeout(resolve, 1));
    }
    deliver(); await rejected; await pending?.catch(() => {});
    expect(await currentOriginalRuntimeDiscoveryWriter()).toBeUndefined();
  } finally { deliver(); await scope.catch(() => {}); await f.close(); }
});

it('reader retirement blocks further directory grants without deleting old bytes', async () => {
  const f = await prepared(), writer = createRuntimeDiscoveryOutputWriter(f.reader, f.descriptor.inventory);
  try {
    const built = await writer.build(async path => result(path));
    await writer.close(); closeRuntimeDiscoveryRootReader(f.reader);
    await expect(currentRuntimeDiscoveryRootReader(f.reader)).rejects.toThrow('UNISSUED');
    expect(await readFile(built.file, 'utf8')).toBe('export const neutral = 1;');
  } finally { await f.close(); }
});

// Genuine completed-writer negative and actual cold/warm/import source-boundary
// qualification remain with the separately selected real compiler journey.
// These tests never fabricate a joined compiler receipt or evaluate output.

// Genuine writer IO + serializer/fingerprint only; emitted text is DATA,
// never imported/evaluated. Explicit inert callback metadata, no origin grant.
function serializedScratchCallback(file: string) {
  const callback = async () => undefined;
  Object.defineProperty(callback, Symbol.for('archimancy.applicationCallbackSource'), {
    value: { file, line: 1, column: 1, generated: true, source: 'async () => undefined' },
  });
  return serializeApplicationCallback({registrar:'gateway',argumentIndex:1,
    property:'deployment.authenticate',label:'neutral scratch callback',callback});
}
type ScratchGateway = Extract<ApplicationGraph['nodes'][number], { readonly kind: 'gateway' }>;
function scratchGatewayGraph(file: string): ApplicationGraph {
  const application=app('neutral-owned-scratch-graph'),base=applicationGraphFor(application.composition);
  if(!base)throw Error('NEUTRAL_AUTHORING_GRAPH_REQUIRED');
  const callback=serializedScratchCallback(file);
  const profile={selector:'neutral',cases:{local:callback},default:callback};
  const gateway:ScratchGateway={
    id:'gateway.neutral',kind:'gateway',name:'neutral',stability:'stable',visibility:'public',
    queries:[],commands:[],subscriptions:[],transport:'http-sse',authentication:'external-provider',
    trustedContextAdmission:'server-validated',browserCredentials:'forbidden',
    subscriptionLimits:{perPrincipal:1,total:1},
    routes:{snapshots:'/snapshot',subscriptions:'/subscribe',streamReplay:'/replay',
      streamSubscriptions:'/stream',commandSubmission:'/command',commandProgress:'/progress'},
    resume:'resumableInvalidation',materialization:'generatedDeployment',
    authenticationSource:callback.source,identityReadinessSource:callback.source,
    authorizationReadinessSource:callback.source,commandAuthorizationSource:callback.source,
    ...(callback.location ? {authenticationLocation:callback.location,
      identityReadinessLocation:callback.location,authorizationReadinessLocation:callback.location,
      commandAuthorizationLocation:callback.location} : {}),
    authenticationProfile:profile,identityReadinessProfile:profile,
  };
  return {...base,nodes:[...base.nodes,gateway]};
}
function scratchFingerprint(file:string){
  const value=localRuntimeGraphFingerprint(scratchGatewayGraph(file));
  if(!value)throw Error('NEUTRAL_BOUNDED_FINGERPRINT_REQUIRED');return value;
}
it('owned writer outputs share durable gateway provenance across repeated discoveries without dropping authored locations',async()=>{
  const f=await prepared(),writer=createRuntimeDiscoveryOutputWriter(f.reader,f.descriptor.inventory);
  try{
    const first=await writer.build(async file=>result(file)),second=await writer.build(async file=>result(file));
    expect(first.file).not.toBe(second.file);
    for(const output of [first,second]){
      expect(output.directory.split('/').at(-1)).toMatch(/^\.archimancy-tmp-discovery-[A-Za-z0-9]{6}$/u);
      expect(serializedScratchCallback(output.file).location).toBeUndefined();
      expect(await readFile(output.file,'utf8')).toBe('export const neutral = 1;');
    }
    const before=scratchFingerprint(first.file),after=scratchFingerprint(second.file);
    expect(before.graphDigest).toBe(after.graphDigest);
    expect(firstLocalRuntimeGraphMismatch(before,after)).toBeUndefined();
    const oldFirst=join(f.descriptor.directory,'discovery-first1','entrypoint.mjs');
    const oldSecond=join(f.descriptor.directory,'discovery-second','entrypoint.mjs');
    expect(firstLocalRuntimeGraphMismatch(scratchFingerprint(oldFirst),scratchFingerprint(oldSecond)))
      .toEqual({memberKind:'gateway',pathClass:'source-location'});
    const authored={file:'/neutral/authored/discovery-first1/auth.ts',line:7,column:9};
    expect(durableApplicationCallbackLocation(authored)).toBe(authored);
    expect(firstLocalRuntimeGraphMismatch(scratchFingerprint(authored.file),scratchFingerprint('/neutral/authored/other/auth.ts')))
      .toEqual({memberKind:'gateway',pathClass:'source-location'});
  }finally{await writer.close();await f.close();}
});
it('owned writer census refuses the old ambiguous directory namespace before invoking another build',async()=>{
  const f=await prepared(),writer=createRuntimeDiscoveryOutputWriter(f.reader,f.descriptor.inventory);let called=false;
  try{
    await mkdir(join(f.descriptor.directory,'discovery-oldold'),{mode:0o700});
    await expect(writer.build(async file=>{called=true;return result(file);})).rejects.toThrow('UNISSUED');
    expect(called).toBe(false);
  }finally{await writer.close();await f.close();}
});
