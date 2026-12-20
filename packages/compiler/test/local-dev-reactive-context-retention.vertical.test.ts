// In-memory context-pressure and retirement controls. This is not an owned
// API/native qualification, a build of emitted code, or an application run.
import { beforeEach, expect, it, vi } from 'vitest';
const sdk = vi.hoisted(() => ({ live: 0, peak: 0, created: 0, disposed: 0, failDispose: false,
  beforeDispose: undefined as undefined | (() => Promise<void>) })); // typecast: labelled inert retirement barrier.
vi.mock('../src/bundling/compiler-esbuild-api.js', () => ({
  build: async () => { throw Error('NEUTRAL_UNEXPECTED_COLD_BUILD'); },
  context: async () => {
    if (sdk.live >= 8) throw Error('COMPILER_OWNED_API_UNAVAILABLE check=busy');
    sdk.live++; sdk.created++; sdk.peak = Math.max(sdk.peak, sdk.live);
    let closing: Promise<void> | undefined;
    return { rebuild: async () => ({ metafile: { inputs: {}, outputs: {} }, errors: [], warnings: [] }),
      dispose: () => closing ??= (async () => { await sdk.beforeDispose?.();
        if (sdk.failDispose) throw Error('NEUTRAL_DISPOSE_UNCONFIRMED'); sdk.live--; sdk.disposed++;
      })() };
  },
}));
import { buildReactive, createLocalDevReactiveBuildOwner } from '../src/bundling/local-dev-reactive-build-owner.js';
import { withLocalDevQueryEmissionProgress } from '../src/pipeline/local-dev-query-emission-progress.js';
import { reactiveProcessorGraphFixture } from './fixtures/reactive-processor-graph.js';
import { issuedLocalDevReactiveBuildFailure } from '../src/bundling/local-dev-reactive-build-failure.js';
import { localDevQueryBaselineFailurePhase, localDevQueryFailurePacket } from '../src/pipeline/local-dev-query-failure-phases.js';
import { readLocalDevQueryProcessRefusal } from '../src/pipeline/local-dev-query-process-protocol.js';
beforeEach(() => { Object.assign(sdk, { live: 0, peak: 0, created: 0, disposed: 0, failDispose: false, beforeDispose: undefined }); });
function fixture(policy: { maximumContexts?: number; maximumBuilds?: number } = {}) {
  const graph = reactiveProcessorGraphFixture('event', 2, 8), entrypoint = import.meta.filename;
  const owner = createLocalDevReactiveBuildOwner({ graph, applicationEntrypoint: entrypoint, ...policy });
  const options = (index: number) => ({ entryPoints: [`/neutral/context-${index}.ts`], outfile: `/neutral/context-${index}.mjs`, metafile: true as const }); // typecast: fixed SDK option literal.
  return { owner, options, run: (index: number) => owner.run(() => buildReactive(options(index), graph, entrypoint, true)), graph, entrypoint };
}
it('passes nine logical contexts below the unchanged eight-slot engine guard and reuses hot contexts', async () => {
  const f = fixture();
  try {
    for (let index = 0; index < 9; index++) await f.run(index);
    expect(sdk).toMatchObject({ created: 9, live: 4, peak: 4, disposed: 5 });
    expect(f.owner.observation()).toMatchObject({ contexts: 9, liveContexts: 4, maximumLiveContexts: 4, contextEvictions: 5 });
    const cold: string[] = [], hot: string[] = [];
    // Cold metadata survives: recreate, without changing its signature.
    await withLocalDevQueryEmissionProgress(async step => { cold.push(step); }, () => f.run(0));
    expect(cold).toEqual(['emission-build-entered', 'emission-context-retiring', 'emission-context-creating', 'emission-context-recreated-rebuild']);
    expect(sdk).toMatchObject({ created: 10, live: 4, disposed: 6 });
    // Still hot after the cold-key access.
    await withLocalDevQueryEmissionProgress(async step => { hot.push(step); }, () => f.run(8));
    expect(hot).toEqual(['emission-build-entered', 'emission-context-retained-rebuild']);
    expect(sdk.created).toBe(10); expect(f.owner.observation().rebuilds).toBe(1);
    await expect(f.owner.run(() => buildReactive({ ...f.options(1), minify: true }, f.graph, f.entrypoint, true)))
      .rejects.toThrow('check=options-changed');
    expect(sdk.created).toBe(10);
  } finally { await f.owner.close(); }
  expect(sdk).toMatchObject({ live: 0, disposed: 10 });
});
it('joins the oldest idle disposal before creating its replacement', async () => {
  const f = fixture(); let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; }), blocked = new Promise<void>(resolve => { release = resolve; });
  try {
    for (let index = 0; index < 4; index++) await f.run(index);
    sdk.beforeDispose = async () => { entered(); await blocked; };
    const pending = f.run(4); await started;
    expect(sdk).toMatchObject({ created: 4, live: 4, disposed: 0 });
    release(); await pending; sdk.beforeDispose = undefined;
    expect(sdk).toMatchObject({ created: 5, live: 4, disposed: 1 });
  } finally { release?.(); sdk.beforeDispose = undefined; await f.owner.close(); }
});
it('keeps uncertain disposal owned, latches refusal, and never opens a replacement slot', async () => {
  const f = fixture();
  for (let index = 0; index < 4; index++) await f.run(index);
  sdk.failDispose = true;
  await expect(f.run(4)).rejects.toThrow('NEUTRAL_DISPOSE_UNCONFIRMED');
  expect(sdk.created).toBe(4); expect(sdk.live).toBe(4);
  sdk.failDispose = false;
  const refusal = await f.run(5).then(() => undefined, cause => cause);
  expect(String(refusal)).toContain('check=context-retirement');
  const phase = localDevQueryBaselineFailurePhase(issuedLocalDevReactiveBuildFailure(refusal), undefined);
  expect(phase).toBe('baseline-reactive-build-context-retirement');
  if (!phase) throw Error('NEUTRAL_ISSUED_PHASE_REQUIRED');
  const boot = { nonce: 'a'.repeat(64), binding: 'sha256:' + 'b'.repeat(64) };
  const packet = localDevQueryFailurePacket(boot, phase);
  expect(readLocalDevQueryProcessRefusal(packet, boot)?.phase).toBe(phase);
  await expect(f.owner.close()).rejects.toThrow('LOCAL_DEV_REACTIVE_BUILD_DISPOSAL_INCOMPLETE');
  expect(f.owner.observation()).toMatchObject({ state: 'closing', liveContexts: 1, contextRetirementUnconfirmed: true });
  // The remaining object is deliberately an inert failed-close fixture, not an
  // actual native resource or a claimed successful owner close.
});
it('keeps the original logical-context ceiling', async () => {
  const f = fixture({ maximumContexts: 2 });
  try { await f.run(0); await f.run(1); await expect(f.run(2)).rejects.toThrow('check=capacity'); expect(sdk.created).toBe(2); }
  finally { await f.owner.close(); }
});
