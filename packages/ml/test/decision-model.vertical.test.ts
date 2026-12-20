// typecast-file-boundary: test doubles stand in for Hub, object-store and serving responses, which the assertions then check.
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, profileFragment } from '@archimancy/archimancy';
import { createDecisionJournal, createMemoryDecisionInvocationStore, type DecisionWireInput, ML } from '@archimancy/ml';
import { applicationDecisionProviderConformance } from '@archimancy/ml/decision-conformance';
import {
  type DecisionModelObjectStore, type DecisionServingAdapter, DecisionModelSourceError, decisionModelProvider, directoryDecisionModel,
  huggingFaceDecisionModel, hydrateDecisionModelProvider, objectStoreDecisionModel, resolveDecisionWeights, startDecisionModelServer, strandsDeciderServing,
} from '@archimancy/ml/decision-model';
import { installApplicationMLRuntimeResolver } from '@archimancy/ml/runtime';
import { type } from 'arktype';
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeDecider } from './fixtures/fake-decider-server.mjs';

const card = (license?: string) => `---\n${license ? `license: ${license}\n` : ''}base_model: neutral/base\npipeline_tag: text-classification\n---\n# Neutral decision model\n`;
const fixtureFiles = (license?: string): Record<string, string> => ({
  'model.safetensors': 'weights-bytes-0123456789', 'readout.safetensors': 'readout-bytes', 'config.json': '{"model_type":"neutral"}',
  'tokenizer.json': '{"version":"1"}', 'tokenizer_config.json': '{}', 'README.md': card(license),
});
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

async function directoryWith(files: Record<string, string>): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'decision-model-'));
  for (const [name, content] of Object.entries(files)) await writeFile(join(directory, name), content);
  return directory;
}
const cache = () => mkdtemp(join(tmpdir(), 'decision-model-cache-'));

function hubFetch(files: Record<string, string>, options: { license?: string; commit?: string; corrupt?: string } = {}) {
  const commit = options.commit ?? 'a'.repeat(40);
  const requested: string[] = [];
  const all: Record<string, string> = { ...files, 'pytorch_model.bin': 'pickle', 'golden_vectors.jsonl': 'x', 'assets/figure.png': 'img' };
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    requested.push(url);
    if (url.includes('/api/models/')) {
      return Response.json({ sha: commit, siblings: Object.entries(all).map(([rfilename, content]) => ({ rfilename, size: content.length, ...(rfilename.endsWith('.safetensors') || rfilename.startsWith('tokenizer')
        ? { lfs: { sha256: options.corrupt === rfilename ? 'f'.repeat(64) : sha(content) } } : {}) })),
      cardData: { ...(options.license ? { license: options.license } : {}), base_model: 'neutral/base' }, safetensors: { total: 123 }, pipeline_tag: 'text-classification' });
    }
    const path = url.split(`/resolve/${commit}/`)[1] ?? '';
    return path in all ? new Response(all[path]) : new Response('missing', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, requested };
}

function memoryStore(files: Record<string, string>, prefix: string): DecisionModelObjectStore & { opened: string[] } {
  const opened: string[] = [];
  return { opened,
    async list() { return Object.entries(files).map(([name, content]) => ({ key: `${prefix}${name}`, sizeBytes: content.length, etag: sha(content).slice(0, 32) })); },
    async open(key) { opened.push(key); return (async function* () { yield Buffer.from(files[key.slice(prefix.length)] ?? ''); })(); } };
}

describe('decision model sources', () => {
  it('resolve one model to the same content digest from a Hub repo, a directory and an object store', async () => {
    const files = fixtureFiles('apache-2.0');
    const hub = hubFetch(files, { license: 'apache-2.0' });
    const fromHub = await resolveDecisionWeights(huggingFaceDecisionModel({ repo: 'neutral/model', revision: 'main', fetch: hub.fetchImpl }), { cacheDirectory: await cache() });
    const fromDirectory = await resolveDecisionWeights(directoryDecisionModel({ directory: await directoryWith(files) }), { cacheDirectory: await cache() });
    const store = memoryStore(files, 'models/neutral/');
    const fromStore = await resolveDecisionWeights(objectStoreDecisionModel({ store, location: 's3://artifacts/models/neutral', prefix: 'models/neutral' }), { cacheDirectory: await cache() });
    expect(fromHub.digest).toBe(fromDirectory.digest);
    expect(fromStore.digest).toBe(fromDirectory.digest);
    expect(fromHub.source).toEqual({ kind: 'huggingface', identity: 'neutral/model', revision: 'a'.repeat(40) });
    expect(fromHub.card).toMatchObject({ license: 'apache-2.0', baseModel: 'neutral/base', parameters: 123 });
    expect(fromStore.source.kind).toBe('object-store');
    expect(fromHub.files.find(file => file.path === 'model.safetensors')?.sha256).toBe(sha(files['model.safetensors'] as string));
    expect(fromHub.weightBytes).toBe(files['model.safetensors']?.length as number + (files['readout.safetensors']?.length as number));
  });

  it('downloads only the safetensors, config and tokenizer unit, and reuses a verified cache', async () => {
    const hub = hubFetch(fixtureFiles(), { license: 'mit' });
    const cacheDirectory = await cache();
    const source = huggingFaceDecisionModel({ repo: 'neutral/model', revision: 'main', fetch: hub.fetchImpl });
    await resolveDecisionWeights(source, { cacheDirectory });
    expect(hub.requested.some(url => /pytorch_model|golden|assets/u.test(url))).toBe(false);
    const downloads = hub.requested.filter(url => url.includes('/resolve/')).length;
    expect(downloads).toBe(6);
    await resolveDecisionWeights(source, { cacheDirectory });
    expect(hub.requested.filter(url => url.includes('/resolve/')).length).toBe(downloads);
  });

  it('refuses weights without a declared license, from every source', async () => {
    const files = fixtureFiles();
    const hub = hubFetch(files);
    await expect(resolveDecisionWeights(huggingFaceDecisionModel({ repo: 'neutral/model', revision: 'main', fetch: hub.fetchImpl }), { cacheDirectory: await cache() }))
      .rejects.toMatchObject({ code: 'DECISION_MODEL_LICENSE_MISSING' });
    await expect(resolveDecisionWeights(directoryDecisionModel({ directory: await directoryWith(files) }), { cacheDirectory: await cache() })).rejects.toBeInstanceOf(DecisionModelSourceError);
    await expect(resolveDecisionWeights(objectStoreDecisionModel({ store: memoryStore(files, 'p/'), location: 's3://b/p', prefix: 'p' }), { cacheDirectory: await cache() })).rejects.toMatchObject({ code: 'DECISION_MODEL_LICENSE_MISSING' });
    const declared = await resolveDecisionWeights(directoryDecisionModel({ directory: await directoryWith(files), license: 'apache-2.0' }), { cacheDirectory: await cache() });
    expect(declared.card.license).toBe('apache-2.0');
  });

  it('refuses bytes that do not match the source digest, a mismatched pin, and a source without safetensors', async () => {
    const files = fixtureFiles('mit');
    const corrupt = hubFetch(files, { license: 'mit', corrupt: 'model.safetensors' });
    await expect(resolveDecisionWeights(huggingFaceDecisionModel({ repo: 'neutral/model', revision: 'main', fetch: corrupt.fetchImpl }), { cacheDirectory: await cache() }))
      .rejects.toMatchObject({ code: 'DECISION_MODEL_DIGEST_MISMATCH' });
    await expect(resolveDecisionWeights(directoryDecisionModel({ directory: await directoryWith(files) }), { cacheDirectory: await cache(), digest: `sha256:${'0'.repeat(64)}` }))
      .rejects.toMatchObject({ code: 'DECISION_MODEL_DIGEST_MISMATCH' });
    const { 'model.safetensors': _a, 'readout.safetensors': _b, ...noWeights } = files;
    await expect(resolveDecisionWeights(directoryDecisionModel({ directory: await directoryWith(noWeights) }), { cacheDirectory: await cache() })).rejects.toMatchObject({ code: 'DECISION_MODEL_FILES_INVALID' });
  });
});

describe('decision model provider over a System One server', () => {
  const disposers: (() => Promise<void> | void)[] = [];
  afterEach(async () => { for (const dispose of disposers.splice(0).reverse()) await dispose(); });

  async function bound(options: { bias?: Record<string, object>; onRequest?: (body: unknown) => void } = {}) {
    const weights = await resolveDecisionWeights(directoryDecisionModel({ directory: await directoryWith(fixtureFiles('apache-2.0')) }), { cacheDirectory: await cache() });
    const decider = createFakeDecider({ model: weights.name, ...options });
    const endpoint = await decider.listen();
    disposers.push(() => decider.close());
    return { weights, endpoint, provider: decisionModelProvider({ model: weights, serving: strandsDeciderServing, endpoint }) };
  }

  applicationDecisionProviderConformance({ describe, it: (name, body) => it(name, body, 30_000) }, async () => {
    const { provider } = await bound();
    return { provider, maximumCandidates: 24 };
  });

  const Triage = ML.decision('neutral-triage.v1', {
    state: type({ text: 'string' }),
    questions: {
      queue: ML.question.choice({ instructions: 'Which queue handles the text?', none: 'No queue applies.' }),
      urgent: ML.question.boolean({ proposition: 'The text is time-sensitive.' }),
      severity: ML.question.score({ instructions: 'How severe is it?', rubric: 'severity.v1', bins: [{ id: 'minor', description: 'Minor.' }, { id: 'major', description: 'Major.' }, { id: 'critical', description: 'Critical.' }] }),
    },
    calibration: { version: 'triage.v1', questions: { queue: { minimumProbability: 0.6 } } },
  });
  const queues = [{ id: 'billing', description: 'Billing.' }, { id: 'shipping', description: 'Shipping.' }];

  it('maps choice, boolean and score onto the server types, with none as a real option and score levels in order', async () => {
    const seen: { questions: Record<string, unknown> }[] = [];
    const { provider } = await bound({ onRequest: body => seen.push(body as { questions: Record<string, unknown> }),
      bias: { queue: { choice: [0.1, 0.1, 0.8] }, urgent: { noul: 0.9 }, severity: { score: [0.1, 0.2, 0.7] } } });
    const disposer = installApplicationMLRuntimeResolver(() => provider);
    disposers.push(disposer);
    const result = await Triage.decide({ state: { text: 'Package never arrived.' }, candidates: { queue: queues } });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.questions).toEqual({
      queue: { type: 'choice', instructions: 'Which queue handles the text?', criteria: { billing: 'Billing.', none: 'No queue applies.', shipping: 'Shipping.' } },
      urgent: { type: 'noul', instructions: 'The text is time-sensitive.' },
      severity: { type: 'score', instructions: 'How severe is it?', criteria: ['Minor.', 'Major.', 'Critical.'] },
    });
    expect(result.answers.queue.selected).toBe('shipping');
    expect(result.answers.urgent.distribution).toMatchObject({ true: 0.9, unknown: 0 });
    expect(result.answers.severity.selected).toBe('critical');
    expect(result.answers.severity.distribution).toMatchObject({ minor: 0.1, major: 0.2, critical: 0.7, unknown: 0 });
  });

  it('abstains below the declared threshold and answers none when the model chooses it', async () => {
    const { provider } = await bound({ bias: { queue: { choice: [0.4, 0.3, 0.3] } } });
    disposers.push(installApplicationMLRuntimeResolver(() => provider));
    const abstained = await Triage.decide({ state: { text: 'Unclear.' }, candidates: { queue: queues } });
    expect(abstained.answers.queue.abstained).toBe(true);
    expect(abstained.answers.queue.selected).toBeUndefined();
    const { provider: second } = await bound({ bias: { queue: { choice: [0.05, 0.9, 0.05] } } });
    disposers.push(installApplicationMLRuntimeResolver(() => second));
    expect((await Triage.decide({ state: { text: 'Unrelated.' }, candidates: { queue: queues } })).answers.queue.selected).toBe('none');
  });

  it('journals model identity, weights digest, latency and raw probabilities, and replays without a second call', async () => {
    let calls = 0;
    const { provider, weights } = await bound({ onRequest: () => { calls += 1; }, bias: { queue: { choice: [0.1, 0.8, 0.1] } } });
    disposers.push(installApplicationMLRuntimeResolver(() => provider));
    const journal = createDecisionJournal(createMemoryDecisionInvocationStore());
    const request = { state: { text: 'Late parcel.' }, candidates: { queue: queues }, invocation: { id: 'triage-1', journal } };
    const first = await Triage.decide(request);
    const replay = await Triage.decide(request);
    expect(calls).toBe(1);
    expect(replay.invocation?.attemptId).toBe(first.invocation?.attemptId);
    expect(first.identity).toMatchObject({ model: weights.name, artifactDigest: weights.digest, modelVersion: `${weights.source.identity}@local` });
    expect(first.usage).toMatchObject({ latencyMs: 12.5, inputTokens: 40, outputTokens: 1 });
    expect(first.answers.queue.rawDistribution).toMatchObject({ billing: 0.1, none: 0.8, shipping: 0.1 });
    expect(provider.model.card.license).toBe('apache-2.0');
  });

  it('refuses a server that names a different model, and endpoints outside the declared locality', async () => {
    const { weights, endpoint } = await bound();
    const other = decisionModelProvider({ model: weights, serving: strandsDeciderServing, endpoint, servedModel: 'another-model' });
    await expect(other.predict({ protocol: 'archimancy.decision/v1', state: { text: 'x' }, questions: { pick: { type: 'boolean', instructions: 'p', options: { true: 't', false: 'f', unknown: 'u' } } } } satisfies DecisionWireInput,
      { modelId: 'm.v1', invocationId: 'i', signal: new AbortController().signal })).rejects.toMatchObject({ failure: { code: 'ML_OUTPUT_INVALID' } });
    expect(() => decisionModelProvider({ model: weights, serving: strandsDeciderServing, endpoint: 'http://example.org:8000' })).toThrow(/loopback/u);
    expect(() => decisionModelProvider({ model: weights, serving: strandsDeciderServing, endpoint: 'http://example.org', locality: 'remote' })).toThrow(/https/u);
    expect(decisionModelProvider({ model: weights, serving: strandsDeciderServing, endpoint: 'http://decider.apps.svc:8000', locality: 'cluster' }).locality).toBe('cluster');
  });

  it('hydrates a portable binding and serves another protocol through a new adapter only', async () => {
    const { provider, weights } = await bound();
    const configured = Reflect.get(provider, Symbol.for('archimancy.ml.providerRuntime'));
    expect(hydrateDecisionModelProvider(configured).servingIdentity).toBe(provider.servingIdentity);
    const renamed: DecisionServingAdapter = { ...strandsDeciderServing, protocol: 'neutral.other/v1', readinessPath: '/health' };
    expect(decisionModelProvider({ model: weights, serving: renamed, endpoint: 'http://127.0.0.1:9' }).provider).toBe('neutral.other/v1');
  });

  it('runs an adapter-launched server over resolved weights as a managed process', async () => {
    const weights = await resolveDecisionWeights(directoryDecisionModel({ directory: await directoryWith(fixtureFiles('mit')) }), { cacheDirectory: await cache() });
    const script = new URL('./fixtures/fake-decider-server.mjs', import.meta.url).pathname;
    const launching: DecisionServingAdapter = { ...strandsDeciderServing, launch: (resolved, listen) => ({ command: process.execPath, args: [script, 'serve', String(listen.port), resolved.name] }) };
    const server = await startDecisionModelServer({ weights, serving: launching, port: 18_000 + Math.floor(Math.random() * 2_000), startupTimeoutMs: 20_000 });
    disposers.push(() => server.close());
    const answers = await server.provider().predict({ protocol: 'archimancy.decision/v1', state: { text: 'x' },
      questions: { holds: { type: 'boolean', instructions: 'p', options: { true: 't', false: 'f', unknown: 'u' } } } }, { modelId: 'm.v1', invocationId: 'i', signal: new AbortController().signal });
    expect(answers.model).toBe(weights.name);
    expect(strandsDeciderServing.launch({ directory: '/w', name: 'n' }, { host: '127.0.0.1', port: 8000 }).args).toEqual(['serve', '/w', '--host', '127.0.0.1', '--port', '8000', '--model-name', 'n']);
  }, 60_000);

  it('passes ML.deterministic, ML.localDecision, and decisionModelProvider directly into profileFragment without manual wrappers', async () => {
    const weights = await resolveDecisionWeights(
      directoryDecisionModel({ directory: await directoryWith(fixtureFiles('apache-2.0')) }),
      { cacheDirectory: await cache() },
    );
    const artifact = ML.artifact({
      digest: `sha256:${'c'.repeat(64)}`,
      format: 'fixture',
      mediaType: 'application/vnd.archimancy.ml.fixture+json',
      sizeBytes: 64,
      modelVersion: '2026-11-30',
    });
    const Triage = ML.decision('triage-profile-dx.v1', {
      state: type({ text: 'string' }),
      questions: {
        holds: ML.question.boolean({ proposition: 'Does the neutral claim hold?' }),
      },
    });
    const deterministicFragment = profileFragment('ml-deterministic', (profile) => {
      profile.provide(Triage.model, ML.deterministic({
        artifact,
        output: {
          protocol: 'archimancy.decision/v1',
          model: 'fixture-decider',
          answers: { holds: { true: 0.9, false: 0.05, unknown: 0.05 } },
        },
      }));
    });
    const localDecisionFragment = profileFragment('ml-local-decision', (profile) => {
      profile.provide(Triage.model, ML.localDecision({
        artifact,
        endpoint: 'http://127.0.0.1:8080/v1/decide',
        model: 'local-decider',
      }));
    });
    const strandsServingFragment = profileFragment('ml-strands-decider', (profile) => {
      profile.provide(Triage.model, decisionModelProvider({
        model: weights,
        serving: strandsDeciderServing,
        endpoint: 'http://decider.apps.svc:8000',
        locality: 'cluster',
      }));
    });
    const application = app('ml-profile-dx-proof');
    application.profile('deterministic', (profile) => {
      profile.include(deterministicFragment);
    });
    application.profile('local-decision', (profile) => {
      profile.include(localDecisionFragment);
    });
    application.profile('strands-serving', (profile) => {
      profile.include(strandsServingFragment);
    });

    expect(application.implementationPlan('deterministic').implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({
          provider: expect.objectContaining({ package: '@archimancy/ml', export: 'ML.deterministic' }),
        }),
        configuration: expect.objectContaining({ kind: 'ml-deterministic' }),
      }),
    ]));
    expect(application.implementationPlan('local-decision').implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({
          provider: expect.objectContaining({ package: '@archimancy/ml', export: 'ML.localDecision' }),
        }),
        configuration: expect.objectContaining({ kind: 'ml-local-decision', model: 'local-decider' }),
      }),
    ]));
    expect(application.implementationPlan('strands-serving').implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({
          provider: expect.objectContaining({ package: '@archimancy/ml', export: 'decisionModelProvider' }),
        }),
        configuration: expect.objectContaining({
          kind: 'ml-decision-model',
          provider: strandsDeciderServing.protocol,
          locality: 'cluster',
        }),
      }),
    ]));
  });
});
