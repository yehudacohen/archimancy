// typecast-file-boundary: the scripted model decodes generic OpenAI-compatible
// request bodies at its loopback transport edge.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type {
  ApplicationAgentHarnessProvider,
  ApplicationAgentHarnessRequest,
  ApplicationAgentHarnessResult,
} from './contracts.js';

/**
 * A loopback OpenAI-compatible chat model with scripted replies. Harnesses
 * under test point their provider configuration at `baseURL`. Every request
 * must carry `Authorization: Bearer <apiKey>`, which proves the model key
 * reached the model without the suite reading it from the harness.
 */
export interface ScriptedChatModel {
  readonly baseURL: string;
  readonly modelId: string;
  readonly apiKey: string;
  readonly requests: readonly Record<string, unknown>[];
  /** Requests refused because they lacked the model key. */
  readonly unauthorized: number;
  reply(text: string): void;
  delay(milliseconds: number): void;
  close(): Promise<void>;
}

export async function startScriptedChatModel(options: { readonly modelId?: string } = {}): Promise<ScriptedChatModel> {
  const modelId = options.modelId ?? 'scripted-coder';
  const apiKey = `scripted-${randomUUID()}`;
  const requests: Record<string, unknown>[] = [];
  let text = '';
  let delayMilliseconds = 0;
  let unauthorized = 0;
  const server = createServer((request, response) => void serve(request, response).catch(() => response.destroy()));
  async function serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.authorization !== `Bearer ${apiKey}`) {
      unauthorized += 1;
      response.writeHead(401, { 'content-type': 'application/json' }).end('{"error":{"message":"missing key"}}');
      return;
    }
    if (request.method === 'GET' && request.url?.endsWith('/models')) {
      json(response, { object: 'list', data: [{ id: modelId, object: 'model', owned_by: 'scripted' }] });
      return;
    }
    if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) {
      response.writeHead(404).end();
      return;
    }
    const body = await bodyJson(request);
    requests.push(body);
    const reply = text;
    if (delayMilliseconds > 0) await new Promise(resolve => setTimeout(resolve, delayMilliseconds));
    if (response.destroyed) return;
    if (Reflect.get(body, 'stream') === true) {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      response.write(`data: ${JSON.stringify({ id: 'chatcmpl-scripted', object: 'chat.completion.chunk', created: 1, model: modelId, choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }] })}\n\n`);
      response.write(`data: ${JSON.stringify({ id: 'chatcmpl-scripted', object: 'chat.completion.chunk', created: 1, model: modelId, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 12, total_tokens: 24 } })}\n\n`);
      response.end('data: [DONE]\n\n');
      return;
    }
    json(response, {
      id: 'chatcmpl-scripted', object: 'chat.completion', created: 1, model: modelId,
      choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 12, total_tokens: 24 },
    });
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Scripted model did not bind a TCP port.');
  return {
    baseURL: `http://127.0.0.1:${address.port}/v1`,
    modelId,
    apiKey,
    requests,
    get unauthorized() { return unauthorized; },
    reply(value) { text = value; },
    delay(milliseconds) { delayMilliseconds = milliseconds; },
    async close() {
      server.closeAllConnections();
      server.close();
      if (server.listening) await once(server, 'close');
    },
  };
}

/** The advisory proposal a harness returns for one admitted source file. */
export function agentHarnessProposalText(input: { readonly path: string; readonly before: string; readonly after: string; readonly summary: string }): string {
  return JSON.stringify({
    protocol: 'archimancy.developmentChangeProposal/v1alpha1',
    message: input.summary,
    plan: {
      id: `plan_${createHash('sha256').update(input.summary).digest('hex').slice(0, 12)}`,
      summary: input.summary,
      requestedOutcome: input.summary,
      contextReferents: [],
      files: [{ path: input.path, baseDigest: sourceDigest(input.before), nextText: input.after, classification: 'update' }],
      graphChanges: [], schemaChanges: [], authorityChanges: [], infrastructureChanges: [], dependencies: [], risks: [], validation: [],
      rollbackBoundary: { kind: 'agent-owned-hunks', files: [input.path] },
    },
  });
}

export function sourceDigest(text: string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

/** The test runner's `describe`, `it`, `beforeAll` and `afterAll`. */
export interface AgentHarnessConformanceHarness {
  describe(name: string, body: () => void): unknown;
  it(name: string, body: () => Promise<void>, timeoutMs?: number): unknown;
  beforeAll(body: () => Promise<void>, timeoutMs?: number): unknown;
  afterAll(body: () => Promise<void>, timeoutMs?: number): unknown;
}

export type StoppableAgentHarness = ApplicationAgentHarnessProvider & { stop?(): Promise<void> };

export interface AgentHarnessConformanceSubject {
  /**
   * Creates a harness wired to `model`: its provider configuration names
   * `model.baseURL` and `model.modelId`, and it receives `model.apiKey` only as a
   * secret. Each call is a replacement instance for the same logical harness.
   */
  createHarness(model: ScriptedChatModel): Promise<StoppableAgentHarness>;
  /** Absolute directory the suite may use for leased workspace roots. */
  readonly workspaceRoot: string;
  cleanup?(): Promise<void>;
}

/**
 * AgentHarness conformance: fenced admission, one logical run per id, normalized
 * Secret-safe results, cancellation, proposals bound to the admitted source, and
 * harness replacement that owns no actor or workspace identity.
 */
export function agentHarnessConformance(
  harness: AgentHarnessConformanceHarness,
  name: string,
  makeSubject: () => Promise<AgentHarnessConformanceSubject>,
): void {
  const { describe, it, beforeAll, afterAll } = harness;
  describe(`AgentHarness conformance (${name})`, () => {
    let subject: AgentHarnessConformanceSubject;
    let model: ScriptedChatModel;
    let active: StoppableAgentHarness;
    beforeAll(async () => {
      subject = await makeSubject();
      model = await startScriptedChatModel();
      active = await subject.createHarness(model);
    }, 120_000);
    afterAll(async () => {
      await active?.stop?.();
      await model?.close();
      await subject?.cleanup?.();
    }, 60_000);

    const before = 'export const greeting = "before";\n';
    const request = (runId: string, overrides: Partial<ApplicationAgentHarnessRequest> = {}): ApplicationAgentHarnessRequest => {
      const fencingToken = overrides.fencingToken ?? `fence-${runId}`;
      return {
        apiVersion: 'archimancy.agentHarnessRun/v1alpha1',
        runId,
        fencingToken,
        instruction: 'Change the greeting as proposed.',
        model: { apiVersion: 'archimancy.aiModel/v1alpha1', name: 'coding', capabilities: [], constraints: {} },
        workspace: {
          apiVersion: 'archimancy.codeWorkspaceLease/v1alpha1',
          id: `lease-${runId}`, workspace: 'conformance', runId, fencingToken, generation: 1,
          root: subject.workspaceRoot, baseRevision: 'revision-one',
          acquiredAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(),
        },
        source: { revision: 'revision-one', files: [{ path: 'app.ts', digest: sourceDigest(before), text: before }] },
        deadline: new Date(Date.now() + 300_000).toISOString(),
        grants: ['source.read'],
        ...overrides,
      };
    };
    const secretSafe = (result: ApplicationAgentHarnessResult) => {
      assert.ok(!JSON.stringify(result).includes(model.apiKey), 'results never carry the model key');
    };

    it('completes one run with a change bound to the admitted source, then replays it', async () => {
      const after = 'export const greeting = "after";\n';
      model.reply(agentHarnessProposalText({ path: 'app.ts', before, after, summary: 'Conformance update' }));
      model.delay(0);
      const input = request(`run-${randomUUID()}`);
      const result = await active.run(input);
      assert.equal(result.apiVersion, 'archimancy.agentHarnessResult/v1alpha1');
      assert.equal(result.status, 'completed');
      assert.equal(result.runId, input.runId);
      assert.ok(result.sessionId);
      assert.deepEqual(result.changes, [{ path: 'app.ts', baseDigest: sourceDigest(before), nextText: after }]);
      assert.deepEqual(result.events.map(event => event.sequence), result.events.map((_, index) => index + 1));
      assert.equal(model.unauthorized, 0, 'every model request carried the key');
      assert.ok(model.requests.length > 0);
      secretSafe(result);
      const requestsAfterRun = model.requests.length;
      assert.deepEqual(await active.run(input), result, 'a retry reattaches to the same logical run');
      assert.equal(model.requests.length, requestsAfterRun, 'a replay makes no model call');
    }, 180_000);

    it('fails closed on stale fencing, a foreign workspace lease and an expired deadline', async () => {
      const after = 'export const greeting = "fenced";\n';
      model.reply(agentHarnessProposalText({ path: 'app.ts', before, after, summary: 'Fenced update' }));
      const input = request(`run-${randomUUID()}`);
      await active.run(input);
      await assert.rejects(active.run({ ...input, fencingToken: 'stale', workspace: { ...input.workspace, fencingToken: 'stale' } }));
      const other = request(`run-${randomUUID()}`);
      await assert.rejects(active.run({ ...other, workspace: { ...other.workspace, runId: 'someone-else' } }));
      await assert.rejects(active.run(request(`run-${randomUUID()}`, { deadline: new Date(Date.now() - 1_000).toISOString() })));
    }, 180_000);

    it('refuses a proposal outside the admitted source revision', async () => {
      model.reply(agentHarnessProposalText({ path: 'app.ts', before: 'export const greeting = "stale";\n', after: 'x', summary: 'Outside update' }));
      const outcome = await active.run(request(`run-${randomUUID()}`)).then(
        result => ({ result }),
        (error: unknown) => ({ error }),
      );
      if ('result' in outcome) {
        assert.notEqual(outcome.result.status, 'completed');
        assert.deepEqual(outcome.result.changes, []);
      }
    }, 180_000);

    it('cancels an in-flight run without changes and treats a second cancel as terminal', async () => {
      model.reply(agentHarnessProposalText({ path: 'app.ts', before, after: 'export const greeting = "must-not-apply";\n', summary: 'Cancelled update' }));
      model.delay(20_000);
      const input = request(`run-${randomUUID()}`);
      const seen = model.requests.length;
      const running = active.run(input);
      try {
        const deadline = Date.now() + 120_000;
        while (model.requests.length === seen) {
          if (Date.now() > deadline) throw new Error('The harness never called the model.');
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        const cancel = { runId: input.runId, fencingToken: input.fencingToken, workspace: input.workspace.workspace };
        await assert.rejects(active.cancel({ ...cancel, fencingToken: 'stale' }));
        assert.deepEqual(await active.cancel(cancel), { status: 'cancelled' });
        const result = await running;
        assert.equal(result.status, 'cancelled');
        assert.deepEqual(result.changes, []);
        secretSafe(result);
        assert.deepEqual(await active.cancel(cancel), { status: 'alreadyTerminal' });
      } finally {
        model.delay(0);
        await running.catch(() => undefined);
      }
    }, 180_000);

    it('lets a replacement harness instance continue without owning actor or workspace identity', async () => {
      await active.stop?.();
      active = await subject.createHarness(model);
      const after = 'export const greeting = "after-replacement";\n';
      model.reply(agentHarnessProposalText({ path: 'app.ts', before, after, summary: 'Replacement update' }));
      const result = await active.run(request(`run-${randomUUID()}`));
      assert.equal(result.status, 'completed');
      assert.deepEqual(result.changes, [{ path: 'app.ts', baseDigest: sourceDigest(before), nextText: after }]);
      secretSafe(result);
    }, 180_000);
  });
}

async function bodyJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Model request body is invalid.');
  return value as Record<string, unknown>;
}

function json(response: ServerResponse, value: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
}
