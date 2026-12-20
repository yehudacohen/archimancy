// typecast-file-boundary: the campaign intentionally loads source or extracted package entrypoints and erases their module-specific generics.
import { mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

type Loaded = {
  readonly proxyApplicationQueryMultiplex: typeof import('../packages/archimancy/src/application-query-multiplex-proxy.js').proxyApplicationQueryMultiplex;
  readonly consumeWithBoundedConcurrency: typeof import('../packages/archimancy/src/bounded-concurrency.js').consumeWithBoundedConcurrency;
  readonly patchGeneratedJobStatusConfigMapData: typeof import('../packages/archimancy/src/application-generated-job-status.js').patchGeneratedJobStatusConfigMapData;
  readonly addApplicationGraphNode: typeof import('../packages/archimancy/src/application-graph-state.js').addApplicationGraphNode;
  readonly createSignedEnvelopeCodec: typeof import('../packages/runtime/src/signed-envelope.js').createSignedEnvelopeCodec;
  readonly signedEnvelopeUtf8Key: typeof import('../packages/runtime/src/signed-envelope.js').signedEnvelopeUtf8Key;
  readonly staticSignedEnvelopeKeyProvider: typeof import('../packages/runtime/src/signed-envelope.js').staticSignedEnvelopeKeyProvider;
  readonly ArchimancyLocalResourceStore: typeof import('../packages/server/src/local-resource-authority.js').ArchimancyLocalResourceStore;
};

type CampaignResult = { readonly name: string; readonly status: 'pass' | 'fail' | 'blocked' | 'not-run'; readonly evidence?: string };

const sourceModules = {
  archimancyProxy: new URL('../packages/archimancy/src/application-query-multiplex-proxy.ts', import.meta.url),
  bounded: new URL('../packages/archimancy/src/bounded-concurrency.ts', import.meta.url),
  jobStatus: new URL('../packages/archimancy/src/application-generated-job-status.ts', import.meta.url),
  graph: new URL('../packages/archimancy/src/application-graph-state.ts', import.meta.url),
  signed: new URL('../packages/runtime/src/signed-envelope.ts', import.meta.url),
  local: new URL('../packages/server/src/local-resource-authority.ts', import.meta.url),
} as const;

async function loadModules(mode: 'source' | 'packed', packedRoot?: string): Promise<Loaded> {
  const moduleUrl = (key: keyof typeof sourceModules, packedPackage: string): URL => {
    if (mode === 'source') return sourceModules[key];
    if (!packedRoot) throw new Error('--packed-root is required in packed mode.');
    return pathToFileURL(resolve(packedRoot, 'node_modules/@archimancy', packedPackage));
  };
  const [proxy, bounded, jobStatus, graph, signed, local] = await Promise.all([
    // static-import-exception: packed mode must load the freshly extracted package tree.
    import(moduleUrl('archimancyProxy', 'archimancy/dist/application-query-multiplex-proxy.js').href),
    // static-import-exception: packed mode must load the freshly extracted package tree.
    import(moduleUrl('bounded', 'archimancy/dist/bounded-concurrency.js').href),
    // static-import-exception: packed mode must load the freshly extracted package tree.
    import(moduleUrl('jobStatus', 'archimancy/dist/application-generated-job-status.js').href),
    // static-import-exception: packed mode must load the freshly extracted package tree.
    import(moduleUrl('graph', 'archimancy/dist/application-graph-state.js').href),
    // static-import-exception: packed mode must load the freshly extracted package tree.
    import(moduleUrl('signed', 'runtime/dist/signed-envelope.js').href),
    // static-import-exception: packed mode must load the freshly extracted package tree.
    import(moduleUrl('local', 'server/dist/local-resource-authority.js').href),
  ]);
  return {
    proxyApplicationQueryMultiplex: proxy.proxyApplicationQueryMultiplex,
    consumeWithBoundedConcurrency: bounded.consumeWithBoundedConcurrency,
    patchGeneratedJobStatusConfigMapData: jobStatus.patchGeneratedJobStatusConfigMapData,
    addApplicationGraphNode: graph.addApplicationGraphNode,
    createSignedEnvelopeCodec: signed.createSignedEnvelopeCodec,
    signedEnvelopeUtf8Key: signed.signedEnvelopeUtf8Key,
    staticSignedEnvelopeKeyProvider: signed.staticSignedEnvelopeKeyProvider,
    ArchimancyLocalResourceStore: local.ArchimancyLocalResourceStore,
  };
}

function rejectingThenable(kind: 'hostile' | 'deep' | 'cyclic'): unknown {
  const reason = new Error(`observer-${kind}`);
  if (kind === 'hostile') {
    // biome-ignore lint/suspicious/noThenProperty: the campaign intentionally constructs a hostile thenable.
    return { get then() { throw reason; } };
  }
  if (kind === 'cyclic') {
    const cyclic: { then: (_resolve: (value: unknown) => void, reject: (cause: unknown) => void) => void } = {
      // biome-ignore lint/suspicious/noThenProperty: the campaign intentionally constructs a cyclic thenable rejection.
      then: (_resolve, reject) => reject(cyclic),
    };
    return cyclic;
  }
  // biome-ignore lint/suspicious/noThenProperty: the campaign intentionally constructs a rejecting thenable.
  let result: unknown = { then: (_resolve: (value: unknown) => void, reject: (cause: unknown) => void) => reject(reason) };
  for (let index = 0; index < 64; index += 1) {
    const next = result;
    // biome-ignore lint/suspicious/noThenProperty: the campaign intentionally constructs a deep thenable chain.
    result = { then: (resolve: (value: unknown) => void) => resolve(next) };
  }
  return result;
}

async function observeUnhandled(run: () => Promise<void>): Promise<void> {
  const reasons: unknown[] = [];
  const listener = (reason: unknown) => reasons.push(reason);
  process.on('unhandledRejection', listener);
  try {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    process.off('unhandledRejection', listener);
  }
  if (reasons.length > 0) throw new Error(`unhandledRejections=${reasons.length}`);
}

async function runCampaign(modules: Loaded): Promise<CampaignResult[]> {
  const cases: Array<{ readonly name: string; readonly run: () => Promise<void> }> = [
    {
      name: 'query-multiplex onUpstreamError',
      run: async () => {
        const response = await modules.proxyApplicationQueryMultiplex(
          new Request('http://localhost/__archimancy/v1/queries/multiplex', { method: 'POST', body: JSON.stringify({ subscriptions: [{ id: 'one', query: 'cards', cursor: 'cursor', input: {} }] }) }),
          { resolve: () => ({ id: 'upstream', handle: async () => { throw new Error('upstream'); } }), onUpstreamError: () => rejectingThenable('hostile') as never },
        );
        if (response?.status !== 502) throw new Error(`status=${response?.status}`);
      },
    },
    {
      name: 'signed-envelope observe after signing',
      run: async () => {
        const key = modules.signedEnvelopeUtf8Key('observer-isolation-key-0123456789abcd');
        const codec = modules.createSignedEnvelopeCodec({
          purpose: 'observer-isolation',
          keys: modules.staticSignedEnvelopeKeyProvider({ current: { id: 'current', key } }),
          validatePayload: (value: unknown) => value as { readonly value: string },
          observe: () => rejectingThenable('cyclic') as never,
        });
        const token = await codec.sign({ value: 'ok' });
        if (typeof token !== 'string' || token.length === 0) throw new Error('signing did not return a token');
      },
    },
    {
      name: 'bounded-concurrency observe',
      run: async () => {
        async function* source() { yield 1; yield 2; }
        let completed = 0;
        await modules.consumeWithBoundedConcurrency(source(), 2, async () => { completed += 1; }, () => rejectingThenable('hostile') as never);
        if (completed !== 2) throw new Error(`completed=${completed}`);
      },
    },
    {
      name: 'generated-job-status diagnostic',
      run: async () => {
        let patches = 0;
        const result = await modules.patchGeneratedJobStatusConfigMapData({
          statusPatch: { archimancy: { jobs: {} } },
          concurrency: { updateStrategy: 'resourceVersionRetry', maxAttempts: 1, retryDiagnostic: 'archimancy-job-status-reconciler-status-store-conflict-retry', retryExhaustedDiagnostic: 'archimancy-job-status-reconciler-status-store-conflict-exhausted', failurePolicy: 'failClosed' },
          read: async () => ({}),
          patch: async () => { patches += 1; },
          isConflict: () => false,
          diagnostic: () => rejectingThenable('deep') as never,
        });
        if (patches !== 1 || result.attempts !== 1) throw new Error(`patches=${patches},attempts=${result.attempts}`);
      },
    },
    {
      name: 'application-graph-state onChange',
      run: async () => {
        const state = { graphNodes: [], graphEdges: [], providerRequirements: [], providerBindings: [], onChange: () => rejectingThenable('hostile') as never };
        modules.addApplicationGraphNode(state, { id: 'node', kind: 'resource' } as never);
        if (state.graphNodes.length !== 1) throw new Error(`nodes=${state.graphNodes.length}`);
      },
    },
    {
      name: 'local-resource-authority listener',
      run: async () => {
        const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-observer-isolation-'));
        const store = new modules.ArchimancyLocalResourceStore(join(root, 'state.json'));
        store.subscribe(() => rejectingThenable('deep') as never);
        const created = await store.create({ group: 'apps', version: 'v1', plural: 'widgets' }, { kind: 'Widget', metadata: { name: 'one' } });
        if (created.metadata.name !== 'one' || store.get({ group: 'apps', version: 'v1', plural: 'widgets', name: 'one' }).metadata.name !== 'one') throw new Error('local resource was not committed');
      },
    },
    {
      name: 'local-resource-authority sync listener throw',
      run: async () => {
        const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-observer-isolation-sync-'));
        const store = new modules.ArchimancyLocalResourceStore(join(root, 'state.json'));
        store.subscribe(() => { throw new Error('observer-sync'); });
        const created = await store.create({ group: 'apps', version: 'v1', plural: 'widgets' }, { kind: 'Widget', metadata: { name: 'one' } });
        if (created.metadata.name !== 'one' || store.get({ group: 'apps', version: 'v1', plural: 'widgets', name: 'one' }).metadata.name !== 'one') throw new Error('sync listener changed the committed result');
      },
    },
  ];
  const results: CampaignResult[] = [];
  for (const item of cases) {
    try {
      await observeUnhandled(item.run);
      results.push({ name: item.name, status: 'pass' });
    } catch (error) {
      results.push({ name: item.name, status: 'fail', evidence: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}

const mode = process.argv.includes('--packed') ? 'packed' : 'source';
const packedRoot = process.argv.find((argument) => argument.startsWith('--packed-root='))?.slice('--packed-root='.length);
const report = await runCampaign(await loadModules(mode, packedRoot));
console.log(JSON.stringify({ mode, report }, null, 2));
if (report.some((item) => item.status === 'fail')) process.exitCode = 1;
