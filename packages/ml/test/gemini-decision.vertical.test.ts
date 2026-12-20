// typecast-file-boundary: test stub inspects incoming Gemini Decisions wire payloads and exercises invalid JSON shapes.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { app, applicationGraphFor, profileFragment } from '@archimancy/archimancy';
import { runApplicationProviderTelemetryBoundary } from '@archimancy/archimancy/provider-telemetry-runtime';
import { validateApplicationGraphStructure } from '@archimancy/core';
import {
  ApplicationMLPredictionError,
  buildGeminiDecisionRequest,
  decodeGeminiDecisionResponse,
  type DecisionWireInput,
  geminiDecisionArtifact,
  geminiDecisionDefaultBaseUrl,
  geminiDecisionDefaultModel,
  geminiDecisionProvider,
  ML,
} from '@archimancy/ml';
import { applicationDecisionProviderConformance } from '@archimancy/ml/decision-conformance';
import {
  installApplicationMLRuntimeResolver,
  predictApplicationML,
  registerMLProviderHydrator,
} from '@archimancy/ml/runtime';
import { type } from 'arktype';
import { afterEach, describe, expect, it } from 'vitest';

interface CapturedRequest {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly apiKeyHeader: string | string[] | undefined;
  readonly contentType: string | string[] | undefined;
  readonly body: Record<string, unknown>;
}

interface StubBehavior {
  readonly expectedApiKey?: string;
  readonly status?: number;
  readonly rawBody?: string;
  readonly responseBody?: unknown;
  readonly delayMs?: number;
  readonly choiceProbabilities?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly noulValues?: Readonly<Record<string, number>>;
  readonly scoreProbabilities?: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

interface GeminiStubServer {
  readonly endpoint: string;
  readonly requests: CapturedRequest[];
  close(): Promise<void>;
}

async function startGeminiDecisionsStub(behavior: StubBehavior = {}): Promise<GeminiStubServer> {
  const requests: CapturedRequest[] = [];
  const expectedKey = behavior.expectedApiKey ?? 'test-gemini-key-neutral-001';
  const server: Server = createServer((request: IncomingMessage, response) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      raw += chunk;
    });
    request.on('end', () => {
      const finish = () => {
        if (response.destroyed || response.writableEnded) return;
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        requests.push({
          method: request.method,
          url: request.url,
          apiKeyHeader: request.headers['x-goog-api-key'],
          contentType: request.headers['content-type'],
          body: parsed,
        });

        if (request.method !== 'POST' || request.url !== '/v1beta/decisions') {
          response.statusCode = 404;
          response.setHeader('content-type', 'application/json');
          response.end(JSON.stringify({ error: { code: 'not_found', message: 'Unknown endpoint.' } }));
          return;
        }
        if (request.headers['x-goog-api-key'] !== expectedKey) {
          response.statusCode = 401;
          response.setHeader('content-type', 'application/json');
          response.end(JSON.stringify({ error: { code: 'unauthenticated', message: `Invalid key ${String(request.headers['x-goog-api-key'])}` } }));
          return;
        }
        if (behavior.rawBody !== undefined) {
          response.statusCode = behavior.status ?? 200;
          response.setHeader('content-type', 'application/json');
          response.end(behavior.rawBody);
          return;
        }
        if (behavior.responseBody !== undefined) {
          response.statusCode = behavior.status ?? 200;
          response.setHeader('content-type', 'application/json');
          response.end(JSON.stringify(behavior.responseBody));
          return;
        }

        const questions = (parsed.questions ?? {}) as Record<string, Record<string, unknown>>;
        const answers: Record<string, unknown> = {};
        for (const [name, spec] of Object.entries(questions)) {
          if (spec.type === 'choice') {
            const criteria = (spec.criteria ?? {}) as Record<string, string>;
            const keys = Object.keys(criteria).sort((left, right) => Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8')));
            const custom = behavior.choiceProbabilities?.[name];
            const probabilities = custom ?? Object.fromEntries(keys.map((key, index) => [
              key,
              index === keys.length - 1 ? 1 - (keys.length - 1) * (1 / keys.length) : 1 / keys.length,
            ]));
            const sorted = Object.entries(probabilities).sort(([aKey, aVal], [bKey, bVal]) => bVal - aVal || Buffer.compare(Buffer.from(aKey, 'utf8'), Buffer.from(bKey, 'utf8')));
            const top = sorted[0] ?? [keys[0] ?? '', 1];
            answers[name] = {
              type: 'choice',
              choice: top[0],
              probabilities,
              confidence: top[1],
            };
          } else if (spec.type === 'noul') {
            const p = behavior.noulValues?.[name] ?? 0.85;
            answers[name] = {
              type: 'noul',
              noul: p,
              confidence: Math.max(p, 1 - p),
            };
          } else if (spec.type === 'score') {
            const criteria = (spec.criteria ?? []) as readonly string[];
            const custom = behavior.scoreProbabilities?.[name];
            const probabilities = custom ?? Object.fromEntries(criteria.map((_, index) => [
              String(index),
              index === criteria.length - 1 ? 1 - (criteria.length - 1) * (1 / criteria.length) : 1 / criteria.length,
            ]));
            const legend = Object.fromEntries(criteria.map((description, index) => [String(index), description]));
            const score = Object.entries(probabilities).reduce((total, [idx, prob]) => total + Number(idx) * prob, 0);
            const confidence = Math.max(...Object.values(probabilities));
            answers[name] = {
              type: 'score',
              score,
              legend,
              probabilities,
              confidence,
            };
          }
        }

        const isMultimodal = Array.isArray(parsed.input);
        response.statusCode = behavior.status ?? 200;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({
          answers,
          usage: {
            total_input_tokens: isMultimodal ? 380 : 120,
            input_tokens_by_modality: isMultimodal
              ? [{ modality: 'text', tokens: 122 }, { modality: 'image', tokens: 258 }]
              : [{ modality: 'text', tokens: 120 }],
            total_output_tokens: 0,
            total_tokens: isMultimodal ? 380 : 120,
          },
        }));
      };

      if (behavior.delayMs && behavior.delayMs > 0) {
        const timer = setTimeout(finish, behavior.delayMs);
        request.on('close', () => clearTimeout(timer));
      } else {
        finish();
      }
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

const Triage = ML.decision('neutral-gemini-triage.v1', {
  state: type({ text: 'string' }),
  questions: {
    route: ML.question.choice({ instructions: 'Select the matching queue.', none: 'No queue matches.' }),
    urgent: ML.question.boolean({ proposition: 'The message requires immediate handling.' }),
    severity: ML.question.score({
      instructions: 'Rate issue severity.',
      rubric: 'severity.v1',
      bins: [
        { id: 'low', description: 'Minor inconvenience.' },
        { id: 'medium', description: 'Degraded functionality.' },
        { id: 'high', description: 'Complete outage.' },
      ],
    }),
  },
  calibration: {
    version: 'neutral-gemini-calibration.v1',
    questions: {
      route: { minimumProbability: 0.6 },
    },
  },
});

const queues = [
  { id: 'zeta', description: 'Operations queue.' },
  { id: 'alpha', description: 'Billing queue.' },
];

describe('geminiDecisionProvider', () => {
  const disposers: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const dispose of disposers.splice(0).reverse()) await dispose();
  });

  applicationDecisionProviderConformance({ describe, it: (name, body) => it(name, body, 30_000) }, async () => {
    const stub = await startGeminiDecisionsStub();
    return {
      provider: geminiDecisionProvider({ baseUrl: stub.endpoint, apiKey: 'test-gemini-key-neutral-001' }),
      maximumCandidates: 24,
      close: () => stub.close(),
    };
  });

  it('batches choice, boolean (noul), and score into one v1beta/decisions request with sorted option keys', async () => {
    const stub = await startGeminiDecisionsStub({
      choiceProbabilities: { route: { alpha: 0.82, none: 0.08, zeta: 0.1 } },
      noulValues: { urgent: 0.91 },
      scoreProbabilities: { severity: { '0': 0.05, '1': 0.15, '2': 0.8 } },
    });
    disposers.push(() => stub.close());

    const provider = ML.geminiDecision({
      baseUrl: stub.endpoint,
      apiKey: 'test-gemini-key-neutral-001',
    });
    disposers.push(installApplicationMLRuntimeResolver(() => provider));

    const result = await Triage.decide({
      state: { text: 'Duplicate invoice reported and system unavailable.' },
      candidates: { route: queues },
    });

    expect(stub.requests).toHaveLength(1);
    const wire = stub.requests[0];
    expect(wire?.method).toBe('POST');
    expect(wire?.url).toBe('/v1beta/decisions');
    expect(wire?.apiKeyHeader).toBe('test-gemini-key-neutral-001');
    expect(wire?.body.model).toBe(geminiDecisionDefaultModel);
    expect(wire?.body.input).toBe(JSON.stringify({ text: 'Duplicate invoice reported and system unavailable.' }));
    expect(wire?.body.questions).toEqual({
      route: {
        type: 'choice',
        instructions: 'Select the matching queue.',
        criteria: {
          alpha: 'Billing queue.',
          none: 'No queue matches.',
          zeta: 'Operations queue.',
        },
      },
      urgent: {
        type: 'noul',
        instructions: 'The message requires immediate handling.',
        criteria: {
          true_description: 'The proposition holds.',
          false_description: 'The proposition does not hold.',
        },
      },
      severity: {
        type: 'score',
        instructions: 'Rate issue severity.',
        criteria: ['Minor inconvenience.', 'Degraded functionality.', 'Complete outage.'],
      },
    });
    // Caller option IDs are preserved verbatim in deterministic alphabetical order.
    const routeQuestion = (wire?.body.questions as Record<string, { criteria: Record<string, string> }> | undefined)?.route;
    const sentCriteriaKeys = Object.keys(routeQuestion?.criteria ?? {});
    expect(sentCriteriaKeys).toEqual(['alpha', 'none', 'zeta']);

    expect(result.answers.route).toMatchObject({ selected: 'alpha', abstained: false });
    expect(result.answers.urgent.distribution.true).toBeCloseTo(0.91, 8);
    expect(result.answers.urgent.distribution.false).toBeCloseTo(0.09, 8);
    expect(result.answers.urgent.distribution.unknown).toBe(0);
    expect(result.answers.severity).toMatchObject({ selected: 'high', abstained: false });
    expect(result.answers.severity.distribution).toEqual({ low: 0.05, medium: 0.15, high: 0.8, unknown: 0 });
    expect(result.identity).toMatchObject({
      model: 'gemini-decision-2',
      modelVersion: 'gemini-decision-2',
      artifactDigest: provider.artifact.digest,
    });
    expect(result.usage).toMatchObject({ inputTokens: 120, outputTokens: 0 });
    expect(result.usage?.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('supports explicit model override and deterministic default artifact descriptors', async () => {
    const stub = await startGeminiDecisionsStub();
    disposers.push(() => stub.close());

    const customModel = 'gemini-decision-1';
    const provider = geminiDecisionProvider({
      baseUrl: stub.endpoint,
      model: customModel,
      apiKey: 'test-gemini-key-neutral-001',
    });
    disposers.push(installApplicationMLRuntimeResolver(() => provider));

    const result = await Triage.decide({
      state: { text: 'Neutral sample.' },
      candidates: { route: queues },
    });

    expect(stub.requests[0]?.body.model).toBe(customModel);
    expect(result.identity.model).toBe(customModel);
    expect(geminiDecisionArtifact(customModel, geminiDecisionDefaultBaseUrl).digest).toMatch(/^sha256:[a-f0-9]{64}$/u);
  });

  it('serializes multimodal image input blocks alongside shared JSON state and validates media strictly', async () => {
    const stub = await startGeminiDecisionsStub({
      choiceProbabilities: { route: { alpha: 0.75, none: 0.15, zeta: 0.1 } },
      noulValues: { urgent: 0.8 },
      scoreProbabilities: { severity: { '0': 0.1, '1': 0.3, '2': 0.6 } },
    });
    disposers.push(() => stub.close());

    const provider = geminiDecisionProvider({
      baseUrl: stub.endpoint,
      apiKey: 'test-gemini-key-neutral-001',
    });
    disposers.push(installApplicationMLRuntimeResolver(() => provider));

    const result = await Triage.decide({
      state: { text: 'Inspect attached photos.' },
      candidates: { route: queues },
      media: [
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg==', resolution: 'medium' },
        { type: 'image', mimeType: 'image/jpeg', uri: 'https://files.example.test/sample.jpg', resolution: 'high' },
      ],
    });

    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]?.body.input).toEqual([
      { type: 'text', text: JSON.stringify({ text: 'Inspect attached photos.' }) },
      { type: 'image', mime_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg==', resolution: 'medium' },
      { type: 'image', mime_type: 'image/jpeg', uri: 'https://files.example.test/sample.jpg', resolution: 'high' },
    ]);
    expect(result.usage).toMatchObject({ inputTokens: 380, outputTokens: 0 });

    // Reject unsupported MIME types, gs:// URIs, and ambiguous data+uri before any network call.
    const badMediaCases = [
      [{ type: 'image' as const, mimeType: 'application/octet-stream', data: 'AAAA' }],
      [{ type: 'image' as const, mimeType: 'image/png', uri: 'gs://bucket/object.png' }],
      [{ type: 'image' as const, mimeType: 'image/png', data: 'AAAA', uri: 'https://files.example.test/x.png' }],
      [{ type: 'image' as const, mimeType: 'image/png' }],
    ];
    for (const media of badMediaCases) {
      await expect(Triage.decide({
        state: { text: 'Bad media.' },
        candidates: { route: queues },
        media,
      })).rejects.toMatchObject({ failure: { code: 'ML_INPUT_INVALID', retryable: false } });
    }
    expect(stub.requests).toHaveLength(1);
  });

  it('redacts the API key from errors, receipts, metadata, and refuses portable binding without apiKeySecret', async () => {
    const secretKey = 'synthetic-secret-key-9876543210';
    const stub = await startGeminiDecisionsStub({
      expectedApiKey: secretKey,
      status: 500,
      responseBody: { error: { code: 'internal', message: `Upstream fault while handling x-goog-api-key: ${secretKey}` } },
    });
    disposers.push(() => stub.close());

    const provider = geminiDecisionProvider({
      baseUrl: stub.endpoint,
      apiKey: secretKey,
    });
    disposers.push(installApplicationMLRuntimeResolver(() => provider));

    let caught: unknown;
    try {
      await Triage.decide({ state: { text: 'Trigger server error.' }, candidates: { route: queues } });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ApplicationMLPredictionError);
    const err = caught as ApplicationMLPredictionError;
    expect(err.failure.code).toBe('ML_PROVIDER_FAILED');
    expect(err.failure.retryable).toBe(true);
    expect(err.message).not.toContain(secretKey);
    expect(err.message).toContain('[REDACTED]');
    expect(JSON.stringify(err.receipt)).not.toContain(secretKey);
    expect(JSON.stringify(provider)).not.toContain(secretKey);

    // Literal apiKey without apiKeySecret cannot be bound into compiled artifacts.
    expect(() => Triage.model.callableRuntime?.bind?.(provider)).toThrow(/no portable managed-worker runtime binding/u);

    // Non-loopback plain http and embedded URL credentials are refused.
    expect(() => geminiDecisionProvider({ baseUrl: 'http://api.example.test', apiKey: secretKey })).toThrow(/https/u);
    expect(() => geminiDecisionProvider({ baseUrl: 'https://user:pass@generativelanguage.googleapis.com', apiKey: secretKey })).toThrow(/credentials/u);
  });

  it('maps timeouts and aborted signals to retryable ML_TIMEOUT without calling after pre-abort', async () => {
    const slowStub = await startGeminiDecisionsStub({ delayMs: 400 });
    disposers.push(() => slowStub.close());

    const provider = geminiDecisionProvider({
      baseUrl: slowStub.endpoint,
      apiKey: 'test-gemini-key-neutral-001',
    });
    disposers.push(installApplicationMLRuntimeResolver(() => provider));

    // Pre-aborted signal rejects before making an HTTP request.
    const preAborted = new AbortController();
    preAborted.abort(new Error('already cancelled'));
    await expect(provider.predict(Triage.wire({ state: { text: 'x' }, candidates: { route: queues } }), {
      modelId: Triage.id,
      invocationId: 'inv-abort',
      signal: preAborted.signal,
    })).rejects.toMatchObject({ failure: { code: 'ML_TIMEOUT', retryable: true } });
    expect(slowStub.requests).toHaveLength(0);

    // Live deadline expiry aborts the in-flight request and returns ML_TIMEOUT with receipt.
    let timeoutError: unknown;
    try {
      await Triage.decide({
        state: { text: 'Wait too long.' },
        candidates: { route: queues },
        timeoutMs: 30,
      });
    } catch (error) {
      timeoutError = error;
    }
    expect(timeoutError).toBeInstanceOf(ApplicationMLPredictionError);
    expect((timeoutError as ApplicationMLPredictionError).failure).toMatchObject({ code: 'ML_TIMEOUT', retryable: true });
    expect((timeoutError as ApplicationMLPredictionError).receipt).toMatchObject({ logicalModel: Triage.id });
  });

  it('rejects malformed JSON, non-summing probabilities, and missing or extra option keys as ML_OUTPUT_INVALID', async () => {
    const input: DecisionWireInput = Triage.wire({ state: { text: 'Strict decode check.' }, candidates: { route: queues } });

    // Non-JSON response body
    const brokenJsonStub = await startGeminiDecisionsStub({ rawBody: '{not-valid-json' });
    disposers.push(() => brokenJsonStub.close());
    const provider = geminiDecisionProvider({ baseUrl: brokenJsonStub.endpoint, apiKey: 'test-gemini-key-neutral-001' });
    await expect(provider.predict(input, { modelId: Triage.id, invocationId: 'inv-json', signal: new AbortController().signal }))
      .rejects.toMatchObject({ failure: { code: 'ML_OUTPUT_INVALID', retryable: false } });

    const validNoul = { type: 'noul', noul: 0.7, confidence: 0.7 };
    const validScore = { type: 'score', score: 1.5, probabilities: { '0': 0.1, '1': 0.3, '2': 0.6 }, confidence: 0.6 };
    const validChoice = { type: 'choice', choice: 'alpha', probabilities: { alpha: 0.7, none: 0.2, zeta: 0.1 }, confidence: 0.7 };

    const invalidPayloads: unknown[] = [
      // Missing option key
      { answers: { route: { type: 'choice', choice: 'alpha', probabilities: { alpha: 0.7, zeta: 0.3 }, confidence: 0.7 }, urgent: validNoul, severity: validScore } },
      // Extra option key
      { answers: { route: { type: 'choice', choice: 'alpha', probabilities: { alpha: 0.5, none: 0.2, zeta: 0.2, extra: 0.1 }, confidence: 0.5 }, urgent: validNoul, severity: validScore } },
      // Non-summing probabilities (0.95)
      { answers: { route: { type: 'choice', choice: 'alpha', probabilities: { alpha: 0.65, none: 0.2, zeta: 0.1 }, confidence: 0.65 }, urgent: validNoul, severity: validScore } },
      // Non-summing probabilities (1.05)
      { answers: { route: { type: 'choice', choice: 'alpha', probabilities: { alpha: 0.75, none: 0.2, zeta: 0.1 }, confidence: 0.75 }, urgent: validNoul, severity: validScore } },
      // Negative probability
      { answers: { route: { type: 'choice', choice: 'alpha', probabilities: { alpha: 1.1, none: -0.1, zeta: 0 }, confidence: 1 }, urgent: validNoul, severity: validScore } },
      // Unoffered choice winner
      { answers: { route: { type: 'choice', choice: 'other', probabilities: { alpha: 0.7, none: 0.2, zeta: 0.1 }, confidence: 0.7 }, urgent: validNoul, severity: validScore } },
      // Score missing index
      { answers: { route: validChoice, urgent: validNoul, severity: { type: 'score', score: 1, probabilities: { '0': 0.5, '1': 0.5 }, confidence: 0.5 } } },
      // Score non-summing
      { answers: { route: validChoice, urgent: validNoul, severity: { type: 'score', score: 1, probabilities: { '0': 0.2, '1': 0.2, '2': 0.2 }, confidence: 0.2 } } },
      // Noul out of range
      { answers: { route: validChoice, urgent: { type: 'noul', noul: 1.2, confidence: 1 }, severity: validScore } },
      // Missing question
      { answers: { route: validChoice, urgent: validNoul } },
      // Extra question
      { answers: { route: validChoice, urgent: validNoul, severity: validScore, unasked: validNoul } },
    ];

    for (const payload of invalidPayloads) {
      expect(() => decodeGeminiDecisionResponse(payload, input, 'gemini-decision-1')).toThrow(ApplicationMLPredictionError);
      try {
        decodeGeminiDecisionResponse(payload, input, 'gemini-decision-1');
      } catch (error) {
        expect((error as ApplicationMLPredictionError).failure.code).toBe('ML_OUTPUT_INVALID');
      }
    }

    // Prompt feedback block_reason maps to non-retryable ML_PROVIDER_FAILED.
    expect(() => decodeGeminiDecisionResponse({
      answers: {},
      prompt_feedback: { block_reason: 'SAFETY', block_reason_message: 'Blocked.' },
    }, input, 'gemini-decision-1')).toThrow(ApplicationMLPredictionError);
  });

  it('maps HTTP 429, 500, 408, 401, 404, and 400 errors to typed ApplicationMLPredictionError codes', async () => {
    const input = Triage.wire({ state: { text: 'Error mapping.' }, candidates: { route: queues } });
    const cases: readonly {
      readonly status: number;
      readonly responseBody: unknown;
      readonly expectedCode: string;
      readonly expectedRetryable: boolean;
    }[] = [
      { status: 429, responseBody: { error: { code: 'resource_exhausted', message: 'Quota exceeded.' } }, expectedCode: 'ML_PROVIDER_FAILED', expectedRetryable: true },
      { status: 500, responseBody: { error: { code: 'internal', message: 'Backend failure.' } }, expectedCode: 'ML_PROVIDER_FAILED', expectedRetryable: true },
      { status: 503, responseBody: { error: { code: 'unavailable', message: 'Temporarily unavailable.' } }, expectedCode: 'ML_PROVIDER_FAILED', expectedRetryable: true },
      { status: 408, responseBody: { error: { code: 'deadline_exceeded', message: 'Timed out.' } }, expectedCode: 'ML_TIMEOUT', expectedRetryable: true },
      { status: 401, responseBody: { error: { code: 'unauthenticated', message: 'Bad key.' } }, expectedCode: 'ML_PROVIDER_FAILED', expectedRetryable: false },
      { status: 404, responseBody: { error: { code: 'not_found', message: 'Model not found.' } }, expectedCode: 'ML_MODEL_VERSION_UNAVAILABLE', expectedRetryable: false },
      { status: 400, responseBody: { error: { code: 'safety', message: 'Blocked by safety filter.' } }, expectedCode: 'ML_PROVIDER_FAILED', expectedRetryable: false },
      { status: 400, responseBody: { error: { code: 'invalid_argument', message: 'Invalid field.' } }, expectedCode: 'ML_INPUT_INVALID', expectedRetryable: false },
    ];

    for (const entry of cases) {
      const stub = await startGeminiDecisionsStub({ status: entry.status, responseBody: entry.responseBody });
      disposers.push(() => stub.close());
      const provider = geminiDecisionProvider({ baseUrl: stub.endpoint, apiKey: 'test-gemini-key-neutral-001' });
      await expect(provider.predict(input, {
        modelId: Triage.id,
        invocationId: `inv-${entry.status}`,
        signal: new AbortController().signal,
      })).rejects.toMatchObject({
        failure: { code: entry.expectedCode, retryable: entry.expectedRetryable },
      });
    }
  });

  it('binds via application.provide with a Secret reference and hydrates in managed workers', async () => {
    const runtimeSecretValue = 'managed-worker-gemini-secret-42';
    const stub = await startGeminiDecisionsStub({
      expectedApiKey: runtimeSecretValue,
      choiceProbabilities: { route: { alpha: 0.1, none: 0.15, zeta: 0.75 } },
      noulValues: { urgent: 0.25 },
      scoreProbabilities: { severity: { '0': 0.7, '1': 0.2, '2': 0.1 } },
    });
    disposers.push(() => stub.close());

    const binding = geminiDecisionProvider({
      baseUrl: stub.endpoint,
      apiKeySecret: { name: 'gemini-api-credentials', key: 'apiKey', namespace: 'apps' },
    });

    // Binds cleanly into application.provide and profileFragment without embedding any secret value.
    const application = app('gemini-decision-binding-proof');
    application.provide(Triage.model, binding);
    const graph = applicationGraphFor(application.composition);
    expect(graph && validateApplicationGraphStructure(graph).filter(d => d.severity === 'error')).toEqual([]);

    const fragment = profileFragment('gemini-decision-profile', (profile) => {
      profile.provide(Triage.model, binding);
    });
    application.profile('hosted-decision', (profile) => {
      profile.include(fragment);
    });
    expect(application.implementationPlan('hosted-decision').implementations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        identity: expect.objectContaining({
          provider: expect.objectContaining({ package: '@archimancy/ml', export: 'geminiDecisionProvider' }),
        }),
        configuration: expect.objectContaining({
          kind: 'ml-gemini-decision',
          model: 'gemini-decision-2',
          apiKeySecret: { apiVersion: 'v1', kind: 'Secret', name: 'gemini-api-credentials', key: 'apiKey', namespace: 'apps' },
        }),
      }),
    ]));

    // Portable runtime contract carries env + secretEnv (never the secret value).
    const runtimeContract = Triage.model.callableRuntime?.bind?.(binding);
    expect(runtimeContract?.env).toBeDefined();
    expect(runtimeContract?.secretEnv).toBeDefined();
    const secretEnvEntries = Object.entries(runtimeContract?.secretEnv ?? {});
    expect(secretEnvEntries).toHaveLength(1);
    const [secretEnvName, secretBinding] = secretEnvEntries[0] as [string, { secret: { kind: string; name: string; namespace?: string }; key: string }];
    expect(secretBinding).toEqual({
      secret: { apiVersion: 'v1', kind: 'Secret', name: 'gemini-api-credentials', namespace: 'apps' },
      key: 'apiKey',
    });
    expect(JSON.stringify(runtimeContract)).not.toContain(runtimeSecretValue);

    const input = Triage.wire({ state: { text: 'Hydrated worker call.' }, candidates: { route: queues } });
    const hydratedEnvironment = {
      ...(runtimeContract?.env ?? {}),
      [secretEnvName]: runtimeSecretValue,
    };

    const result = await runApplicationProviderTelemetryBoundary(
      { interface: 'MLModel', nodeId: 'provider.mlmodel.v1alpha1.neutral-gemini-triage.v1', member: 'predict' },
      () => predictApplicationML(input, {}, hydratedEnvironment),
    );

    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]?.apiKeyHeader).toBe(runtimeSecretValue);
    expect(result.receipt).toMatchObject({
      logicalModel: 'neutral-gemini-triage.v1',
      provider: 'google-gemini-decisions',
      providerVersion: 'v1beta',
      artifactDigest: binding.artifact.digest,
    });
    const interpreted = Triage.interpret(input, result.output as never);
    expect(interpreted.route).toMatchObject({ selected: 'zeta', abstained: false });
    expect(interpreted.severity).toMatchObject({ selected: 'low', abstained: false });

    // Missing injected secret fails closed in managed worker.
    await expect(runApplicationProviderTelemetryBoundary(
      { interface: 'MLModel', nodeId: 'provider.mlmodel.v1alpha1.neutral-gemini-triage.v1', member: 'predict' },
      () => predictApplicationML(input, {}, runtimeContract?.env ?? {}),
    )).rejects.toMatchObject({ failure: { code: 'ML_PROVIDER_FAILED', retryable: false } });

    // Decision object and `.decide` both carry provider dependency metadata pointing to `Triage.model`.
    const depsSymbol = Symbol.for('archimancy.applicationProviderDependencies');
    expect(Reflect.get(Triage, depsSymbol)).toEqual([Triage.model]);
    expect(Reflect.get(Triage.decide, depsSymbol)).toEqual([Triage.model]);

    // Calling `Triage.decide(...)` inside a managed worker hydrates directly from the
    // compiler-injected `ARCHIMANCY_ML_PROVIDER_*` + secret env vars without an explicit runtimeResolver.
    const previousEnv = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(hydratedEnvironment)) {
      previousEnv.set(key, process.env[key]);
      process.env[key] = value;
    }
    try {
      const decisionResult = await Triage.decide({
        state: { text: 'Direct decide call hydrated from workload env.' },
        candidates: { route: queues },
      });
      expect(stub.requests).toHaveLength(2);
      expect(stub.requests[1]?.apiKeyHeader).toBe(runtimeSecretValue);
      expect(decisionResult.answers.route).toMatchObject({ selected: 'zeta', abstained: false });
      expect(decisionResult.answers.severity).toMatchObject({ selected: 'low', abstained: false });
      expect(decisionResult.receipt).toMatchObject({
        logicalModel: 'neutral-gemini-triage.v1',
        provider: 'google-gemini-decisions',
        providerVersion: 'v1beta',
      });
    } finally {
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    // Without hydrated env vars or a runtimeResolver, `Triage.decide(...)` fails closed.
    await expect(Triage.decide({
      state: { text: 'Unconfigured runtime.' },
      candidates: { route: queues },
    })).rejects.toMatchObject({ failure: { code: 'ML_MODEL_VERSION_UNAVAILABLE', retryable: false } });
  });

  it('preserves deterministic UTF-8 option order in buildGeminiDecisionRequest and rejects conflicting hydrator registration', () => {
    const input: DecisionWireInput = {
      protocol: 'archimancy.decision/v1',
      state: { note: 'Order independence.' },
      questions: {
        pick: {
          type: 'choice',
          instructions: 'Pick one.',
          options: { zebra: 'Z.', alpha: 'A.', none: 'None.' },
        },
      },
    };
    const request = buildGeminiDecisionRequest(input);
    const pick = request.questions.pick;
    expect(pick?.type).toBe('choice');
    if (pick?.type === 'choice') {
      expect(Object.keys(pick.criteria)).toEqual(['alpha', 'none', 'zebra']);
    }

    expect(() => registerMLProviderHydrator('gemini-decision', () => {
      throw new Error('conflicting hydrator');
    })).toThrow(/already registered/u);
  });
});
