// typecast-file-boundary: serving responses are validated field by field before they become a decision wire output.
// The decision model provider. Three things stay separate:
//   - the model source (decision-model-source.ts): safetensors weights from a
//     Hugging Face repo, a local directory or an object store prefix, resolved,
//     digested and license-checked;
//   - the serving adapter (below): one serving protocol's request and response,
//     plus how to launch its server over a resolved weights directory;
//   - the question mapping: DecisionWireInput's choice, boolean and score
//     questions, with none and unknown, which the adapter translates and the
//     decision's calibration turns into answers or abstentions.
// Another decision or classification model with a different serving protocol
// needs a new adapter, not a new provider.
import { spawn } from 'node:child_process';
import type { ApplicationCapabilityImplementation } from '@archimancy/archimancy';
import { type DecisionWireInput, type DecisionWireOutput, decisionUnknownOption } from './decision-inference.js';
import type { DecisionModelWeights } from './decision-model-source.js';
import { defineMLModelCapabilityImplementation } from './capability-implementation.js';
import { type ApplicationMLArtifact, type ApplicationMLPredictionContext, type ApplicationMLProvider, ApplicationMLPredictionError, ML } from './index.js';

/** The weights' identity, license and sizes, without the local directory: what a deployed binding carries. */
export * from './decision-model-source.js';

export type DecisionModelManifest = Omit<DecisionModelWeights, 'directory'>;

export interface DecisionServingResult {
  readonly answers: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly model: string;
  readonly usage?: { readonly inputTokens: number; readonly outputTokens: number };
  readonly latencyMs?: number;
}

export interface DecisionServingRequest {
  readonly path: string;
  readonly body: unknown;
  /** Strict decoding of this request's response into complete distributions over exactly the offered options. */
  decode(raw: unknown): DecisionServingResult;
}

/** One serving protocol. The first is Strands Decider's /v1/systemone. */
export interface DecisionServingAdapter {
  /** Versioned protocol id, recorded in the binding. */
  readonly protocol: string;
  readonly readinessPath: string;
  /** The HTTP requests that answer a wire input; their results are merged. */
  requests(input: DecisionWireInput): readonly DecisionServingRequest[];
  /** The command that serves resolved weights on a port. The weights directory is local; the adapter never sees the source. */
  launch(weights: Pick<DecisionModelWeights, 'directory' | 'name'>, listen: { readonly host: string; readonly port: number; readonly device?: string }): { readonly command: string; readonly args: readonly string[] };
}

const invalid = (detail: string): never => { throw new ApplicationMLPredictionError({ code: 'ML_OUTPUT_INVALID', message: `Decision serving output invalid: ${detail}.`, retryable: false }); };
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0);

/** A server that rounds its probabilities (Decider prints four decimals) is renormalized within that rounding, and no further. */
function roundedDistribution(raw: Readonly<Record<string, unknown>>, ids: readonly string[], label: string): Record<string, number> {
  if (Object.keys(raw).length !== ids.length || ids.some(id => !Object.hasOwn(raw, id))) return invalid(`${label} probability coverage`);
  let sum = 0;
  for (const id of ids) {
    const probability = raw[id];
    if (typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1) return invalid(`${label} probability range`);
    sum += probability;
  }
  if (!(sum > 0) || Math.abs(sum - 1) > 5e-5 * ids.length + 1e-6) return invalid(`${label} probabilities not normalized`);
  return Object.fromEntries(ids.map(id => [id, (raw[id] as number) / sum]));
}

export const strandsDeciderProtocol = 'strands-decider.systemone/v1' as const;

/**
 * Strands Decider V2's System One wire: POST /v1/systemone with a `state` and
 * a `questions` map. choice maps to choice (the offered options, none
 * included, are its criteria), boolean to noul (P(true); false is its
 * complement) and score to score (ordered criteria). The server has no unknown
 * output, so unknown carries zero mass; abstaining is the decision's
 * calibrated threshold, and none is a real option the model can choose.
 */
export const strandsDeciderServing: DecisionServingAdapter = Object.freeze({
  protocol: strandsDeciderProtocol,
  readinessPath: '/ping',
  requests(input: DecisionWireInput): readonly DecisionServingRequest[] {
    const questions: Record<string, unknown> = {};
    for (const [name, asked] of Object.entries(input.questions)) {
      if (asked.type === 'choice') questions[name] = { type: 'choice', instructions: asked.instructions, criteria: asked.options };
      else if (asked.type === 'boolean') questions[name] = { type: 'noul', instructions: asked.instructions };
      else {
        const levels = asked.levels;
        if (!levels || levels.length < 2 || levels.some(level => !Object.hasOwn(asked.options, level))) return invalid(`score ${name} has no ordered levels`);
        questions[name] = { type: 'score', instructions: asked.instructions, criteria: levels.map(level => asked.options[level]) };
      }
    }
    const demonstrations = input.examples?.map(example => ({ state: example.state, options: example.options, labels: example.labels }));
    const body = { state: demonstrations?.length ? { state: input.state, examples: demonstrations } : input.state, questions };
    return [{
      path: '/v1/systemone', body,
      decode(raw: unknown): DecisionServingResult {
        if (!record(raw) || typeof raw.model !== 'string' || !raw.model.trim() || !record(raw.answers)) return invalid('envelope');
        const answers: Record<string, Record<string, number>> = {};
        if (Object.keys(raw.answers).length !== Object.keys(input.questions).length) return invalid('answer coverage');
        for (const [name, asked] of Object.entries(input.questions)) {
          const answer = raw.answers[name];
          if (!record(answer)) return invalid(`answer ${name}`);
          const ids = Object.keys(asked.options);
          if (asked.type === 'choice') {
            if (answer.type !== 'choice' || !record(answer.probabilities)) return invalid(`choice ${name}`);
            answers[name] = roundedDistribution(answer.probabilities, ids, name);
          } else if (asked.type === 'boolean') {
            const probability = answer.noul;
            if (answer.type !== 'noul' || typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1) return invalid(`noul ${name}`);
            answers[name] = { true: probability, false: 1 - probability, [decisionUnknownOption]: 0 };
          } else {
            const levels = asked.levels as readonly string[];
            if (answer.type !== 'score' || !record(answer.probabilities)) return invalid(`score ${name}`);
            const byIndex = roundedDistribution(answer.probabilities, levels.map((_, index) => String(index)), name);
            answers[name] = { ...Object.fromEntries(levels.map((level, index) => [level, byIndex[String(index)] as number])), [decisionUnknownOption]: 0 };
          }
        }
        const usage = record(raw.usage) ? raw.usage : {};
        const latency = typeof raw.latency_ms === 'number' && Number.isFinite(raw.latency_ms) && raw.latency_ms >= 0 ? raw.latency_ms : undefined;
        return { answers, model: raw.model, usage: { inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens) }, ...(latency === undefined ? {} : { latencyMs: latency }) };
      },
    }];
  },
  launch(weights: Pick<DecisionModelWeights, 'directory' | 'name'>, listen: { readonly host: string; readonly port: number; readonly device?: string }) {
    return { command: 'strands-decider', args: ['serve', weights.directory, '--host', listen.host, '--port', String(listen.port), '--model-name', weights.name, ...(listen.device ? ['--device', listen.device] : [])] };
  },
});

const adapters = new Map<string, DecisionServingAdapter>([[strandsDeciderProtocol, strandsDeciderServing]]);
/** Adds a serving protocol, so a hydrated binding can name it. */
export function registerDecisionServingAdapter(adapter: DecisionServingAdapter): void {
  const existing = adapters.get(adapter.protocol);
  if (existing && existing !== adapter) throw new Error(`Decision serving protocol ${adapter.protocol} is already registered.`);
  adapters.set(adapter.protocol, adapter);
}

export interface DecisionModelProviderOptions {
  readonly model: DecisionModelManifest;
  readonly serving: DecisionServingAdapter;
  /** The serving URL: a local loopback process, an in-cluster service or a remote service. */
  readonly endpoint: string;
  /** `local` requires loopback http, `cluster` allows http inside the cluster, `remote` requires https. Default local. */
  readonly locality?: 'local' | 'cluster' | 'remote';
  /** The model id the server must name in each response. Defaults to the weights' serving name. */
  readonly servedModel?: string;
  readonly maximumRequestBytes?: number;
  readonly fetch?: typeof globalThis.fetch;
}

export type DecisionModelProvider = ApplicationMLProvider<DecisionWireInput, DecisionWireOutput> & { readonly model: DecisionModelManifest };

/** The binding's artifact: content-addressed by the weights' file digests, naming the source and revision. */
export function decisionModelArtifact(model: DecisionModelManifest): ApplicationMLArtifact {
  return ML.artifact({ digest: model.digest, format: 'safetensors', mediaType: 'application/vnd.archimancy.decision-weights', sizeBytes: model.sizeBytes,
    modelVersion: `${model.source.identity}@${model.source.revision}`, source: `${model.source.kind}:${model.source.identity}@${model.source.revision}` });
}

export function decisionModelProvider(
  options: DecisionModelProviderOptions,
): ApplicationCapabilityImplementation<DecisionModelProvider> {
  const model = Object.freeze(structuredClone(options.model));
  if (!model.card.license.trim()) throw new Error('A decision model binding requires weights with a declared license.');
  const endpoint = new URL(options.endpoint);
  const locality = options.locality ?? 'local';
  if (endpoint.username || endpoint.password) throw new Error('A decision model endpoint carries no credentials.');
  const loopback = endpoint.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname);
  if (locality === 'local' ? !loopback : locality === 'remote' ? endpoint.protocol !== 'https:' : !['http:', 'https:'].includes(endpoint.protocol)) {
    throw new Error(`A ${locality} decision model endpoint must be ${locality === 'local' ? 'loopback http' : locality === 'remote' ? 'https' : 'http or https'}.`);
  }
  const served = options.servedModel ?? model.name;
  const maximumRequestBytes = options.maximumRequestBytes ?? 262_144;
  const transport = options.fetch ?? globalThis.fetch;
  const artifact = decisionModelArtifact(model);
  const provider: DecisionModelProvider = {
    kind: 'ml-decision-model', provider: options.serving.protocol, providerVersion: 'v1',
    servingIdentity: `${served}@${model.digest}`, artifact, capabilities: [ML.predict], deterministic: false, locality, maximumBatchSize: 1, model,
    async predict(input: DecisionWireInput, context: ApplicationMLPredictionContext): Promise<DecisionWireOutput> {
      const answers: Record<string, Readonly<Record<string, number>>> = {};
      let inputTokens = 0, outputTokens = 0, latencyMs = 0, sawUsage = false;
      for (const request of options.serving.requests(input)) {
        const body = JSON.stringify(request.body);
        if (Buffer.byteLength(body) > maximumRequestBytes) throw new ApplicationMLPredictionError({ code: 'ML_INPUT_INVALID', message: 'Decision request exceeds its byte budget.', retryable: false });
        const response = await transport(new URL(request.path, endpoint.href).href, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: context.signal });
        if (!response.ok) throw new ApplicationMLPredictionError({ code: 'ML_PROVIDER_FAILED', message: `Decision server answered HTTP ${response.status}.`, retryable: response.status >= 500 });
        const result = request.decode(await response.json());
        if (result.model !== served) return invalid(`model identity ${result.model} is not the bound ${served}`);
        Object.assign(answers, result.answers);
        if (result.usage) { sawUsage = true; inputTokens += result.usage.inputTokens; outputTokens += result.usage.outputTokens; }
        latencyMs += result.latencyMs ?? 0;
      }
      return { answers, model: served, ...(sawUsage ? { usage: { inputTokens, outputTokens } } : {}), latencyMs };
    },
  };
  Object.defineProperty(provider, Symbol.for('archimancy.ml.providerRuntime'), {
    enumerable: false,
    value: Object.freeze({ kind: 'decision-model', endpoint: endpoint.href, locality, protocol: options.serving.protocol, model, served, maximumRequestBytes }),
  });
  const bound = Object.freeze(provider);
  return defineMLModelCapabilityImplementation({
    provider: { package: '@archimancy/ml', export: 'decisionModelProvider', version: '0.1.0' },
    configuration: {
      kind: bound.kind,
      provider: bound.provider,
      providerVersion: bound.providerVersion,
      servingIdentity: bound.servingIdentity,
      endpoint: endpoint.href,
      locality,
      modelName: model.name,
      servedModel: served,
      artifactDigest: model.digest,
      modelVersion: artifact.modelVersion,
    },
    runtimeAdapter: '@archimancy/ml/runtime',
    readiness: 'archimancy.ml.ml-decision-model.readiness/v1alpha1',
    lifecycle: locality === 'remote' ? 'external' : 'application',
    migration: 'archimancy.ml.ml-decision-model.migration/v1alpha1',
    evidence: ['decisionModelProvider.conformance'],
    maturity: locality === 'remote' ? 'external' : 'beta',
    value: bound,
  });
}

/** @internal Reproduces the portable runtime configuration in a managed worker. */
export function hydrateDecisionModelProvider(configured: Readonly<Record<string, unknown>>): ApplicationMLProvider<DecisionWireInput, DecisionWireOutput> {
  const serving = adapters.get(String(configured.protocol));
  if (!serving) throw new Error(`Decision serving protocol ${String(configured.protocol)} is not registered.`);
  return decisionModelProvider({ model: configured.model as DecisionModelManifest, serving, endpoint: String(configured.endpoint),
    locality: configured.locality as 'local' | 'cluster' | 'remote', servedModel: String(configured.served), maximumRequestBytes: Number(configured.maximumRequestBytes) });
}

export interface DecisionModelServer {
  readonly endpoint: string;
  readonly pid: number;
  /** A provider bound to this server. */
  provider(options?: { readonly maximumRequestBytes?: number }): DecisionModelProvider;
  close(): Promise<void>;
}

/**
 * Runs an adapter's server over resolved weights as a managed local process on
 * loopback, waits for its readiness path, and returns the provider binding.
 * Weights come from resolveDecisionWeights, from any source. The launcher's
 * lifecycle is this handle: close() stops the process.
 */
export async function startDecisionModelServer(options: {
  readonly weights: DecisionModelWeights;
  readonly serving: DecisionServingAdapter;
  readonly port: number;
  readonly device?: string;
  /** Further flags for the adapter's server, such as a numeric precision. Passed through unchanged. */
  readonly extraArgs?: readonly string[];
  /** Warm-up of a large model dominates; default ten minutes. */
  readonly startupTimeoutMs?: number;
  readonly fetch?: typeof globalThis.fetch;
}): Promise<DecisionModelServer> {
  const launch = options.serving.launch(options.weights, { host: '127.0.0.1', port: options.port, ...(options.device ? { device: options.device } : {}) });
  // @environment user PATH
  // @environment user HOME
  const child = spawn(launch.command, [...launch.args, ...(options.extraArgs ?? [])], { stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...(process.env.HOME ? { HOME: process.env.HOME } : {}) } });
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4096); });
  const close = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    await exited; clearTimeout(timer);
  };
  const endpoint = `http://127.0.0.1:${options.port}`;
  const transport = options.fetch ?? globalThis.fetch;
  const deadline = Date.now() + (options.startupTimeoutMs ?? 600_000);
  let stopped: number | null | undefined;
  void exited.then(code => { stopped = code; });
  try {
    for (;;) {
      if (stopped !== undefined) throw new Error(`Decision model server exited with ${stopped} before it was ready: ${stderr.trim().split('\n').slice(-3).join(' | ')}`);
      if (Date.now() > deadline) throw new Error('Decision model server did not become ready in time.');
      const ready = await transport(new URL(options.serving.readinessPath, endpoint).href).then(response => response.ok, () => false);
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  } catch (error) { await close(); throw error; }
  return Object.freeze({ endpoint, pid: child.pid ?? 0, close,
    provider: (extra?: { readonly maximumRequestBytes?: number }) => decisionModelProvider({ model: options.weights, serving: options.serving, endpoint, ...extra }) });
}
