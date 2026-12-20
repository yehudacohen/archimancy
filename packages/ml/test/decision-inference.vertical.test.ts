import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { runApplicationProviderTelemetryBoundary } from '@archimancy/archimancy/provider-telemetry-runtime';
import {
  ApplicationMLPredictionError, decodeSystemOneAnswer, decisionCalibrationMetrics, type DecisionWireInput, evaluateDecisionAnswers,
  fitDecisionTemperature, ML, temperatureScaled,
} from '@archimancy/ml';
import { applicationDecisionProviderConformance } from '@archimancy/ml/decision-conformance';
import { installApplicationMLRuntimeResolver, predictApplicationML } from '@archimancy/ml/runtime';
import { type } from 'arktype';
import { afterEach, describe, expect, it } from 'vitest';

const artifact = ML.artifact({ digest: `sha256:${'d'.repeat(64)}`, format: 'fixture', mediaType: 'application/octet-stream', sizeBytes: 1, modelVersion: 'neutral-decision-1' });

/** A neutral SystemOne server: probability mass goes to options whose description shares a word with the state text. */
async function systemOneServer(model = 'neutral-option-head'): Promise<{ readonly endpoint: string; readonly requests: unknown[]; close(): Promise<void> }> {
  const requests: unknown[] = [];
  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      // typecast: the fixture server reads the SystemOne request the provider sent.
      const wire = JSON.parse(body) as { state: { state: { text: string } }; questions: Record<string, { criteria: Record<string, string> }> };
      requests.push(wire);
      const [name, question] = Object.entries(wire.questions)[0] ?? [];
      const words = new Set(wire.state.state.text.toLowerCase().split(/\W+/u).filter(Boolean));
      const weights = Object.fromEntries(Object.entries(question?.criteria ?? {}).map(([id, description]) =>
        [id, 1 + 4 * description.toLowerCase().split(/\W+/u).filter(word => words.has(word)).length]));
      const total = Object.values(weights).reduce((sum, value) => sum + value, 0);
      const probabilities = Object.fromEntries(Object.entries(weights).map(([id, value]) => [id, value / total]));
      const choice = Object.entries(probabilities).sort(([, a], [, b]) => b - a)[0]?.[0];
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ answers: { [name ?? '']: { type: 'choice', choice, confidence: probabilities[choice ?? ''], probabilities } },
        usage: { input_tokens: 10, output_tokens: 0 }, model, latency_ms: 2 }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo; // typecast: a listening TCP server has an address.
  return { endpoint: `http://127.0.0.1:${port}`, requests, close: () => new Promise(resolve => server.close(() => resolve())) };
}

const Match = ML.decision('neutral-match.v1', {
  state: type({ text: 'string' }),
  questions: {
    match: ML.question.choice({ instructions: 'Select the catalog entry the text describes.', none: 'No entry matches.' }),
    isColor: ML.question.boolean({ proposition: 'The text names a color.' }),
  },
  calibration: { version: 'neutral-calibration.v1', questions: { match: { temperature: 1, minimumProbability: 0.5, minimumMargin: 0.1 } } },
}, { requirements: { locality: 'local' } });

const disposers: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const dispose of disposers.splice(0).reverse()) await dispose(); });

async function served() {
  const server = await systemOneServer();
  disposers.push(() => server.close());
  const provider = ML.localDecision({ endpoint: server.endpoint, model: 'neutral-option-head', artifact });
  disposers.push(installApplicationMLRuntimeResolver(() => provider));
  return { server, provider };
}

describe('DecisionInference', () => {
  it('asks each question over the offered options and returns calibrated answers with full identity', async () => {
    const { server } = await served();
    const result = await Match.decide({ state: { text: 'deep blue sapphire ring' },
      candidates: { match: [{ id: 'entry-1', description: 'A sapphire ring in deep blue.' }, { id: 'entry-2', description: 'A plain silver chain.' }] } });
    expect(Object.keys(result.answers.match.distribution).sort()).toEqual(['entry-1', 'entry-2', 'none']);
    expect(result.answers.match).toMatchObject({ selected: 'entry-1', abstained: false });
    expect(Object.keys(result.answers.isColor.distribution).sort()).toEqual(['false', 'true', 'unknown']);
    expect(result.identity).toMatchObject({ decision: 'neutral-match.v1', calibrationVersion: 'neutral-calibration.v1', model: 'neutral-option-head',
      artifactDigest: artifact.digest, modelVersion: 'neutral-decision-1', questionVersion: Match.questionVersion });
    expect(result.identity.inputDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(result.usage).toMatchObject({ inputTokens: 20, outputTokens: 0, latencyMs: 4 });
    expect(server.requests).toHaveLength(2);
  });

  it('keeps identity independent of candidate order and changes it with the candidate set', async () => {
    await served();
    const one = { id: 'entry-1', description: 'First.' }, two = { id: 'entry-2', description: 'Second.' };
    const forward = await Match.decide({ state: { text: 'x' }, candidates: { match: [one, two] } });
    const reverse = await Match.decide({ state: { text: 'x' }, candidates: { match: [two, one] } });
    const changed = await Match.decide({ state: { text: 'x' }, candidates: { match: [one] } });
    expect(reverse.identity.candidateSetVersion).toBe(forward.identity.candidateSetVersion);
    expect(reverse.identity.inputDigest).toBe(forward.identity.inputDigest);
    expect(changed.identity.candidateSetVersion).not.toBe(forward.identity.candidateSetVersion);
  });

  it('abstains below the declared probability or margin, and on a tie; none is an answer, not an abstention', async () => {
    await served();
    const tied = await Match.decide({ state: { text: 'unrelated words' }, candidates: { match: [{ id: 'entry-1', description: 'Alpha.' }, { id: 'entry-2', description: 'Beta.' }] } });
    expect(tied.answers.match).toMatchObject({ abstained: true });
    expect(tied.answers.match).not.toHaveProperty('selected');
    const none = Match.interpret({ protocol: 'archimancy.decision/v1', state: { text: 'x' }, questions: {
      match: { type: 'choice', instructions: 'i', options: { a: 'A.', none: 'None.' } },
      isColor: { type: 'boolean', instructions: 'p', options: { true: 't', false: 'f', unknown: 'u' } } } },
    { model: 'm', answers: { match: { a: 0.1, none: 0.9 }, isColor: { true: 0.2, false: 0.3, unknown: 0.5 } } });
    expect(none.match).toMatchObject({ selected: 'none', abstained: false });
    // The boolean declares no thresholds, so its top option stands.
    expect(none.isColor).toMatchObject({ selected: 'unknown', abstained: false });
  });

  it('refuses incomplete, extra or unnormalized distributions as invalid output, never a default', async () => {
    const input: DecisionWireInput = { protocol: 'archimancy.decision/v1', state: { text: 'x' }, questions: {
      match: { type: 'choice', instructions: 'i', options: { a: 'A.', none: 'None.' } },
      isColor: { type: 'boolean', instructions: 'p', options: { true: 't', false: 'f', unknown: 'u' } } } };
    const valid = { true: 0.2, false: 0.3, unknown: 0.5 };
    for (const match of [{ a: 1 }, { a: 0.5, none: 0.4, extra: 0.1 }, { a: 0.5, none: 0.4 }, { a: Number.NaN, none: 1 }, { a: -0.1, none: 1.1 }]) {
      expect(() => Match.interpret(input, { model: 'm', answers: { match, isColor: valid } })).toThrow(/DECISION_DISTRIBUTION_INVALID/u);
    }
    expect(() => Match.interpret(input, { model: 'm', answers: { match: { a: 0.5, none: 0.5 } } })).toThrow(/exactly the asked questions/u);
    disposers.push(installApplicationMLRuntimeResolver(() => ML.deterministic({ artifact,
      output: { model: 'm', answers: { match: { 'entry-1': 0.7 }, isColor: valid } } })));
    await expect(Match.decide({ state: { text: 'x' }, candidates: { match: [{ id: 'entry-1', description: 'E.' }] } }))
      .rejects.toMatchObject({ failure: { code: 'ML_OUTPUT_INVALID' } });
  });

  it('refuses invalid candidates before calling any provider', async () => {
    const { server } = await served();
    for (const match of [[], [{ id: 'none', description: 'Reserved.' }], [{ id: 'a', description: 'A.' }, { id: 'a', description: 'Again.' }], [{ id: 'bad id', description: 'Space.' }]]) {
      await expect(Match.decide({ state: { text: 'x' }, candidates: { match } })).rejects.toThrow(/DECISION_INPUT_INVALID/u);
    }
    expect(server.requests).toHaveLength(0);
  });

  it('applies the declared temperature and fits one from labeled samples', () => {
    expect(temperatureScaled({ a: 0.8, b: 0.2 }, 1).a).toBeCloseTo(0.8);
    expect(temperatureScaled({ a: 0.8, b: 0.2 }, 2).a).toBeLessThan(0.8);
    expect(temperatureScaled({ a: 0.8, b: 0.2 }, 0.5).a).toBeGreaterThan(0.8);
    // An overconfident model: 0.95 confidence but right 70% of the time.
    const samples = Array.from({ length: 100 }, (_, index) => ({ rawDistribution: { a: 0.95, b: 0.05 }, label: index % 10 < 7 ? 'a' : 'b' }));
    const fitted = fitDecisionTemperature(samples);
    expect(fitted.temperature).toBeGreaterThan(1);
    expect(temperatureScaled({ a: 0.95, b: 0.05 }, fitted.temperature).a).toBeCloseTo(0.7, 2);
    expect(fitted.expectedCalibrationError).toBeLessThan(decisionCalibrationMetrics(samples.map(sample => ({ distribution: sample.rawDistribution, label: sample.label }))).expectedCalibrationError);
  });

  it('reports precision, recall, abstention and false admissions for a question', () => {
    const answer = (selected: string | undefined) => ({ distribution: {}, rawDistribution: {}, abstained: selected === undefined, margin: 0, ...(selected ? { selected } : {}) });
    expect(evaluateDecisionAnswers([
      { answer: answer('a'), label: 'a' }, { answer: answer('b'), label: 'a' }, { answer: answer(undefined), label: 'a' },
      { answer: answer('none'), label: 'none' }, { answer: answer('a'), label: 'none' },
    ], 'none')).toEqual({ selected: 4, abstained: 1, correct: 2, falseAdmissions: 2, precision: 1 / 3, recall: 1 / 3 });
  });

  it('takes typed, versioned labeled examples and sends them as demonstrations', async () => {
    const { server } = await served();
    const examples = Match.examples('neutral-examples.v1', [{ state: { text: 'blue ring' }, candidates: { match: [{ id: 'entry-1', description: 'Blue ring.' }] },
      labels: { match: 'entry-1', isColor: 'true' } }]);
    expect(examples.digest).toMatch(/^sha256:/u);
    expect(() => Match.examples('bad.v1', [{ state: { text: 'x' }, labels: { isColor: 'maybe' } }])).toThrow(/not an option/u);
    // typecast: a deliberately mistyped state checks the runtime refusal.
    expect(() => Match.examples('bad.v1', [{ state: { text: 1 } as unknown as { text: string }, labels: {} }])).toThrow(/does not match/u);
    const result = await Match.decide({ state: { text: 'blue' }, candidates: { match: [{ id: 'entry-1', description: 'Blue ring.' }] }, examples });
    expect(result.identity.examplesVersion).toBe(`neutral-examples.v1@${examples.digest}`);
    expect(JSON.stringify(server.requests[0])).toContain('"examples"');
  });

  it('serves only a loopback endpoint and checks the served model identity', async () => {
    for (const endpoint of ['https://127.0.0.1:1', 'http://model.example.test', 'http://user:pw@127.0.0.1:1']) {
      expect(() => ML.localDecision({ endpoint, model: 'm', artifact })).toThrow(/loopback/u);
    }
    expect(() => decodeSystemOneAnswer({ model: 'other', answers: { q: { type: 'choice', probabilities: { a: 1 } } } }, 'q', ['a'], 'm')).toThrow(ApplicationMLPredictionError);
    const server = await systemOneServer('different-model');
    disposers.push(() => server.close());
    disposers.push(installApplicationMLRuntimeResolver(() => ML.localDecision({ endpoint: server.endpoint, model: 'neutral-option-head', artifact })));
    await expect(Match.decide({ state: { text: 'x' }, candidates: { match: [{ id: 'a', description: 'A.' }] } })).rejects.toMatchObject({ failure: { code: 'ML_OUTPUT_INVALID' } });
  });

  it('hydrates the local decision provider in a managed worker', async () => {
    const server = await systemOneServer();
    disposers.push(() => server.close());
    const environment = Match.model.callableRuntime?.bind?.(ML.localDecision({ endpoint: server.endpoint, model: 'neutral-option-head', artifact })).env ?? {};
    const input: DecisionWireInput = { protocol: 'archimancy.decision/v1', state: { text: 'x' }, questions: {
      match: { type: 'choice', instructions: 'i', options: { a: 'A.', none: 'None.' } },
      isColor: { type: 'boolean', instructions: 'p', options: { true: 't', false: 'f', unknown: 'u' } } } };
    const result = await runApplicationProviderTelemetryBoundary({ interface: 'MLModel', nodeId: 'provider.mlmodel.v1alpha1.neutral-match.v1', member: 'predict' },
      () => predictApplicationML(input, {}, environment));
    expect(result.receipt).toMatchObject({ logicalModel: 'neutral-match.v1', provider: 'local-systemone', artifactDigest: artifact.digest });
    // typecast: the managed operation returns the decision wire output it validated.
    expect(Match.interpret(input, result.output as never).match.distribution).toHaveProperty('none');
  });
});

applicationDecisionProviderConformance({ describe, it }, async () => {
  const server = await systemOneServer();
  return { provider: ML.localDecision({ endpoint: server.endpoint, model: 'neutral-option-head', artifact }), maximumCandidates: 8, close: () => server.close() };
});
