// typecast-file-boundary: Test doubles intentionally model unknown OpenCode transport payloads.
import {
  type ApplicationProcessActorRuntime,
  type ProcessActorEnsureRequest,
  type ProcessHandle,
  ProcessActorRuntimeError,
  type ProcessPhase,
  sealProcessEndpoint,
} from '@archimancy/runtime/process-actor-runtime';
import { describe, expect, it } from 'vitest';
import { OpenCodeAgentProvider } from '../src/agent/opencode.js';
import { OpenCodeHarnessProvider } from '../src/agent/opencode-code-harness.js';

const actor = { id: 'builder.v1/opencode', key: 'proof' };
const localSource = { provider: 'local', remote: false, consentedAttachmentClasses: ['source'] } as const;

describe('OpenCode development-agent adapter', () => {
  it('starts opencode serve on the process host and keeps provider tools advisory-only', async () => {
    const host = stubHost();
    const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
    const fetch = routedFetch(requests, {
      '/session/ses_adapterproof/message': () => ({ info: { id: 'msg_one' }, parts: [{ id: 'prt_one', type: 'text', text: 'Bounded proposal.' }] }),
      '/session/ses_adapterproof': () => true,
      '/session': () => ({ id: 'ses_adapterproof' }),
    });
    const modelKey = { use: async <T>(callback: (value: string) => T | Promise<T>) => callback('unused') };
    const provider = new OpenCodeAgentProvider({
      host, actor,
      protocolVersion: 'latest-v2',
      environment: { OPENCODE_CONFIG_CONTENT: '{"model":"qualification/coder"}' },
      secrets: [{ kind: 'environment', name: 'ARCHIMANCY_MODEL_KEY', secret: modelKey }],
      model: { providerID: 'qualification', modelID: 'coder' },
      fetch,
    });
    const session = await provider.startSession({ projectId: 'proof', workspaceRoot: '/workspace/proof', mode: 'reviewed-apply', sourceEgress: localSource });
    const [ensured] = host.ensured;
    expect(ensured?.actor).toMatchObject({ ...actor, epoch: 1 });
    expect(ensured?.egress).toEqual({ kind: 'unenforced', reason: 'development' });
    expect(ensured?.secrets).toEqual([{ kind: 'environment', name: 'ARCHIMANCY_MODEL_KEY', secret: modelKey }]);
    expect(ensured?.template).toMatchObject({
      name: 'opencode-serve',
      command: ['opencode', 'serve', '--pure', '--hostname', '127.0.0.1', '--port', '{{port.http}}'],
      cwd: '/workspace/proof',
      environment: { OPENCODE_CONFIG_CONTENT: '{"model":"qualification/coder"}', XDG_DATA_HOME: '{{state}}/data' },
      ports: { http: { authentication: { kind: 'basic', username: 'opencode', passwordEnvironment: 'OPENCODE_SERVER_PASSWORD' } } },
    });
    expect(ensured?.template.environment).not.toHaveProperty('HOME');
    const events = [];
    for await (const event of provider.propose({
      sessionId: session.id,
      request: 'Add a field.',
      requestedOutcome: 'Typed field exists.',
      attachments: [
        { id: 'one', class: 'source', digest: `sha256:${'1'.repeat(64)}`, capturedAtRevision: 'one', resolution: 'exact', redaction: 'none', payload: { file: 'src/app.ts' } },
        { id: 'two', class: 'runtimeTrace', digest: `sha256:${'2'.repeat(64)}`, capturedAtRevision: 'one', resolution: 'exact', redaction: 'none', payload: { secret: 'excluded' } },
      ],
      referents: [],
    })) events.push(event);
    expect(events).toEqual([
      expect.objectContaining({ type: 'status', state: 'planning' }),
      { type: 'message', text: 'Bounded proposal.' },
      expect.objectContaining({ type: 'status', state: 'waiting-for-approval' }),
    ]);
    const promptRequest = requests.find(({ url }) => url.includes(`/session/${session.id}/message`));
    const prompt = JSON.parse(String(promptRequest?.init?.body)) as { readonly parts: readonly { readonly text: string }[]; readonly tools: Readonly<Record<string, boolean>>; readonly model: { readonly providerID: string; readonly modelID: string } };
    expect(prompt.tools).toMatchObject({ bash: false, edit: false, write: false, read: false });
    expect(prompt.parts[0]?.text).toContain('src/app.ts');
    expect(prompt.parts[0]?.text).not.toContain('excluded');
    expect(prompt.model).toEqual({ providerID: 'qualification', modelID: 'coder' });
    expect(promptRequest?.url).toContain('directory=%2Fworkspace%2Fproof');
    expect(new Headers(promptRequest?.init?.headers).get('authorization')).toBe('Basic sealed');
    await provider.close({ sessionId: session.id });
    await provider.stop();
    expect(host.released).toEqual([{ epoch: 1, disposition: 'retain' }]);
  });

  it('rejects remote source egress without explicit attachment consent', async () => {
    const provider = new OpenCodeAgentProvider({ host: stubHost(), actor, protocolVersion: 'latest-v2' });
    await expect(provider.startSession({ projectId: 'proof', workspaceRoot: '/workspace/proof', mode: 'suggest', sourceEgress: { provider: 'remote', remote: true, consentedAttachmentClasses: [] } })).rejects.toThrow(/explicit attachment-class consent/u);
  });

  it('fences the previous adapter by taking the next epoch for the same server actor', async () => {
    const host = stubHost();
    const fetch = routedFetch([], { '/session': () => ({ id: 'ses_epoch' }) });
    const first = new OpenCodeAgentProvider({ host, actor, protocolVersion: 'latest-v2', fetch });
    const second = new OpenCodeAgentProvider({ host, actor, protocolVersion: 'latest-v2', fetch });
    await first.startSession({ projectId: 'one', workspaceRoot: '/workspace/proof', mode: 'reviewed-apply', sourceEgress: localSource });
    await second.startSession({ projectId: 'two', workspaceRoot: '/workspace/proof', mode: 'reviewed-apply', sourceEgress: localSource });
    expect(host.ensured.map(request => request.actor.epoch)).toEqual([1, 2]);
    // The fenced adapter's stop leaves the newer owner's process alone.
    await first.stop();
    expect(host.released).toEqual([]);
    await second.stop();
    expect(host.released).toEqual([{ epoch: 2, disposition: 'retain' }]);
  });

  it('decodes a complete structured proposal without granting provider mutation tools', async () => {
    const proposed = {
      id: 'plan_structured_proof', summary: 'Add one typed field', requestedOutcome: 'The typed field exists.',
      contextReferents: [], files: [{ path: 'src/app.ts', baseDigest: 'absent', nextText: 'export const ready = true;\n', classification: 'create' }],
      graphChanges: [], schemaChanges: [], authorityChanges: [], infrastructureChanges: [], dependencies: [], risks: [], validation: [],
      rollbackBoundary: { kind: 'agent-owned-hunks', files: ['src/app.ts'] },
    };
    const requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
    const provider = new OpenCodeAgentProvider({
      host: stubHost(), actor, protocolVersion: 'latest-v2',
      fetch: routedFetch(requests, {
        '/session/ses_structured/message': () => ({ parts: [{ type: 'text', text: JSON.stringify({ protocol: 'archimancy.developmentChangeProposal/v1alpha1', message: 'Review this exact change.', plan: proposed }) }] }),
        '/session': () => ({ id: 'ses_structured' }),
      }),
    });
    const session = await provider.startSession({ projectId: 'proof', workspaceRoot: '/workspace/proof', mode: 'reviewed-apply', sourceEgress: localSource });
    const events = [];
    for await (const event of provider.propose({ sessionId: session.id, request: 'Add it.', requestedOutcome: 'The typed field exists.', attachments: [], referents: [] })) events.push(event);
    expect(events).toContainEqual({ type: 'message', text: 'Review this exact change.' });
    expect(events).toContainEqual({ type: 'plan', plan: proposed });
    const request = requests.find(({ url }) => url.includes('/message'));
    const body = JSON.parse(String(request?.init?.body)) as { readonly tools: Readonly<Record<string, boolean>> };
    expect(Object.values(body.tools).every((allowed) => allowed === false)).toBe(true);
    await provider.stop();
  });

  it('decodes the minimal plan a real model returns inside a code fence', async () => {
    const digest = `sha256:${'5'.repeat(64)}` as const;
    const reply = `Here is the proposal:\n\`\`\`json\n${JSON.stringify({
      protocol: 'archimancy.developmentChangeProposal/v1alpha1',
      message: 'Change the greeting.',
      plan: { summary: 'Change the greeting.', files: [{ path: 'app.ts', baseDigest: digest, nextText: 'export const ready = true;\n' }] },
    })}\n\`\`\``;
    const provider = new OpenCodeAgentProvider({
      host: stubHost(), actor, protocolVersion: 'latest-v2',
      fetch: routedFetch([], {
        '/session/ses_minimal/message': () => ({ parts: [{ type: 'text', text: reply }] }),
        '/session': () => ({ id: 'ses_minimal' }),
      }),
    });
    const harness = new OpenCodeHarnessProvider({ provider });
    const result = await harness.run(harnessRequest(digest));
    expect(result).toMatchObject({
      status: 'completed',
      summary: 'Change the greeting.',
      changes: [{ path: 'app.ts', baseDigest: digest, nextText: 'export const ready = true;\n' }],
    });
    await harness.stop();
  });

  it('implements the fenced AgentHarness contract and replays one terminal run', async () => {
    const digest = `sha256:${'3'.repeat(64)}` as const;
    let messageRequests = 0;
    const provider = new OpenCodeAgentProvider({
      host: stubHost(), actor, protocolVersion: 'latest-v2',
      fetch: routedFetch([], {
        '/session/ses_harness/message': () => {
          messageRequests += 1;
          return { parts: [{ type: 'text', text: JSON.stringify({ protocol: 'archimancy.developmentChangeProposal/v1alpha1', message: 'Bounded change.', plan: plan(digest) }) }] };
        },
        '/session': () => ({ id: 'ses_harness' }),
      }),
    });
    const harness = new OpenCodeHarnessProvider({ provider });
    const request = harnessRequest(digest);
    const first = await harness.run(request);
    await expect(harness.run(request)).resolves.toEqual(first);
    expect(first).toMatchObject({
      status: 'completed',
      changes: [{ path: 'app.ts', baseDigest: digest, nextText: 'export const ready = true;\n' }],
      receipt: { provider: 'opencode', changeCount: 1 },
    });
    expect(first.receipt).not.toHaveProperty('recoveredEpochs');
    expect(messageRequests).toBe(1);
    await expect(harness.run({
      ...request,
      fencingToken: 'stale-fence',
      workspace: { ...request.workspace, fencingToken: 'stale-fence' },
    })).rejects.toThrow(/stale fencing token/u);
    await harness.stop();
  });

  it('restarts a lost server under a new epoch and reports the recovery on the run', async () => {
    const digest = `sha256:${'4'.repeat(64)}` as const;
    const host = stubHost();
    let messageRequests = 0;
    const provider = new OpenCodeAgentProvider({
      host, actor, protocolVersion: 'latest-v2',
      fetch: routedFetch([], {
        '/session/ses_recovered/message': () => {
          messageRequests += 1;
          if (messageRequests === 1) {
            host.lose();
            throw new TypeError('fetch failed');
          }
          return { parts: [{ type: 'text', text: JSON.stringify({ protocol: 'archimancy.developmentChangeProposal/v1alpha1', message: 'Recovered change.', plan: plan(digest) }) }] };
        },
        '/session': () => ({ id: 'ses_recovered' }),
      }),
    });
    const harness = new OpenCodeHarnessProvider({ provider });
    const result = await harness.run(harnessRequest(digest));
    expect(host.ensured.map(request => request.actor.epoch)).toEqual([1, 2]);
    expect(result.receipt).toMatchObject({ provider: 'opencode', changeCount: 1, recoveredEpochs: [2] });
    expect(result.events).toContainEqual(expect.objectContaining({ type: 'status', payload: expect.objectContaining({ code: 'OPENCODE_SERVER_RECOVERED' }) }));
    await harness.stop();
  });
});

function plan(digest: `sha256:${string}`) {
  return {
    id: 'plan_harness_proof', summary: 'Update the admitted source', requestedOutcome: 'Update it.',
    contextReferents: [], files: [{ path: 'app.ts', baseDigest: digest, nextText: 'export const ready = true;\n', classification: 'update' as const }],
    graphChanges: [], schemaChanges: [], authorityChanges: [], infrastructureChanges: [], dependencies: [], risks: [], validation: [],
    rollbackBoundary: { kind: 'agent-owned-hunks' as const, files: ['app.ts'] },
  };
}

function harnessRequest(digest: `sha256:${string}`) {
  return {
    apiVersion: 'archimancy.agentHarnessRun/v1alpha1' as const,
    runId: 'run-one', fencingToken: 'fence-one', instruction: 'Update it.',
    model: { apiVersion: 'archimancy.aiModel/v1alpha1' as const, name: 'coding', capabilities: [], constraints: {} },
    workspace: {
      apiVersion: 'archimancy.codeWorkspaceLease/v1alpha1' as const,
      id: 'lease-one', workspace: 'repository-one', runId: 'run-one', fencingToken: 'fence-one',
      generation: 1, root: '/workspace/repository-one', baseRevision: 'revision-one',
      acquiredAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
    source: { revision: 'revision-one', files: [{ path: 'app.ts', digest, text: 'export const ready = false;\n' }] },
    deadline: new Date(Date.now() + 60_000).toISOString(), grants: ['source.read'],
  };
}

/** Records what the adapter asks of its host; one process per key, fenced by epoch. */
function stubHost() {
  const ensured: ProcessActorEnsureRequest[] = [];
  const released: { readonly epoch: number; readonly disposition: string }[] = [];
  let current: { handle: ProcessHandle; phase: ProcessPhase } | undefined;
  const isCurrent = (handle: ProcessHandle) => current?.handle.actor.epoch === handle.actor.epoch && current.handle.actor.fence === handle.actor.fence;
  const host: ApplicationProcessActorRuntime = {
    provider: 'test', kind: 'stub-process',
    capabilities: { isolation: 'none', snapshots: [], egressEnforced: false, secretInjection: ['environment'] },
    async ensure(request) {
      ensured.push(request);
      if (current && request.actor.epoch <= current.handle.actor.epoch) throw new Error('stale epoch');
      current = { handle: { apiVersion: 'archimancy.processHandle/v1alpha1', runtime: 'stub-process', actor: request.actor, template: request.template.name, startedAt: new Date().toISOString() }, phase: 'running' };
      return current.handle;
    },
    async endpoint(handle) {
      if (!isCurrent(handle)) throw new Error('stale handle');
      return sealProcessEndpoint('http://opencode.test', { authorization: 'Basic sealed' });
    },
    async exec() { throw new Error('unused'); },
    async suspend() { return undefined; },
    async release(handle, disposition) {
      if (!isCurrent(handle)) throw new ProcessActorRuntimeError('PROCESS_ACTOR_HANDLE_STALE', 'stale');
      released.push({ epoch: handle.actor.epoch, disposition });
      if (current) current.phase = 'suspended';
    },
    async observe() { return current ? { phase: current.phase, epoch: current.handle.actor.epoch } : { phase: 'absent', epoch: 0 }; },
    async close() {},
  };
  return Object.assign(host, { ensured, released, lose() { if (current) current.phase = 'lost'; } });
}

function routedFetch(
  requests: Array<{ readonly url: string; readonly init: RequestInit | undefined }>,
  routes: Readonly<Record<string, () => unknown>>,
): typeof globalThis.fetch {
  return (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, init });
    const path = new URL(url).pathname;
    const value = path === '/global/health'
      ? { healthy: true, version: '1.18.29' }
      : routes[path]?.();
    if (value === undefined) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
}
