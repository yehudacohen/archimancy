import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AI } from '@archimancy/ai';
import { app } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import {
  AgentHarness,
  type ApplicationAgentHarnessProvider,
  CodeWorkspace,
  codeAgent,
  createLocalCodeWorkspaceProvider,
  createLocalProcessRunnerProvider,
  createLocalSourceRepositoryProvider,
  ProcessRunner,
  SourceRepository,
} from '@archimancy/code-agent';
import {
  type ApplicationCodeAgentHttpServer,
  createCodeAgentProviderHttpServer,
  createHttpCodeAgentProviders,
} from '@archimancy/code-agent/http';
import type { ApplicationCodeAgentRuntimeProviders } from '@archimancy/code-agent/runtime';
import { installApplicationCodeAgentRuntimeResolver } from '@archimancy/code-agent/runtime';
import { agentHarnessProposalText, type ScriptedChatModel, startScriptedChatModel } from '@archimancy/code-agent/testing';
import type { OpenCodeHarnessProvider } from '@archimancy/dev/agent/opencode-code-harness';
import { createApplicationRuntimeSecretReader } from '@archimancy/operations';
import { createTestApplicationRuntimeSecretVault } from '@archimancy/operations/runtime-secret-conformance';
import type { ApplicationProcessActorRuntime, ProcessHandle } from '@archimancy/runtime/process-actor-runtime';
import { createLocalProcessActorRuntime } from '@archimancy/runtime/process-actor-runtime-local';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openCodeHarnessOnHost } from './support/opencode-harness.js';

const enabled = process.env.ARCHIMANCY_E2E_OPENCODE === '1';
/**
 * Optional real model: an already running OpenAI-compatible endpoint. Without
 * it the journey uses the scripted loopback model and checks exact text.
 * ARCHIMANCY_E2E_MODEL_KEY, when set, is the endpoint's key; it enters only the
 * test vault and reaches OpenCode through the runtime secret reader.
 */
const realModel = process.env.ARCHIMANCY_E2E_MODEL_BASE_URL && process.env.ARCHIMANCY_E2E_MODEL_ID
  ? { baseURL: process.env.ARCHIMANCY_E2E_MODEL_BASE_URL, modelId: process.env.ARCHIMANCY_E2E_MODEL_ID }
  : undefined;
const turnTimeout = realModel ? 900_000 : 120_000;
const handles: ProcessHandle[] = [];

describe.skipIf(!enabled)('v0.9 local codeAgent on the Local process host', () => {
  let root = '';
  let repositoryRoot = '';
  let scripted: ScriptedChatModel | undefined;
  let baseHost: ApplicationProcessActorRuntime | undefined;
  let harness: OpenCodeHarnessProvider | undefined;
  let providerServer: ApplicationCodeAgentHttpServer | undefined;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'archimancy-code-agent-local-'));
    repositoryRoot = join(root, 'repository-one');
    await mkdir(repositoryRoot);
    await writeFile(join(repositoryRoot, 'package.json'), JSON.stringify({ name: 'code-agent-local', private: true, type: 'module' }));
    await writeFile(join(repositoryRoot, 'app.ts'), 'export const greeting = "before";\n');
    if (!realModel) scripted = await startScriptedChatModel();
  });

  afterAll(async () => {
    await harness?.stop();
    await baseHost?.close();
    await providerServer?.close();
    await scripted?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('starts, prompts, cancels and restarts a real OpenCode session without losing the actor or its receipts', async () => {
    const vault = createTestApplicationRuntimeSecretVault({ values: { 'coding-model-key': scripted?.apiKey ?? process.env.ARCHIMANCY_E2E_MODEL_KEY ?? 'local-model-needs-no-key' } });
    // The harness is the key's only reader; the host opens it for the server's spawn.
    const modelKey = createApplicationRuntimeSecretReader<string>({
      vault, secret: 'coding-model-key', actor: { id: 'opencode-harness' },
      validate: value => { if (typeof value !== 'string') throw new Error('invalid'); return value; },
    });
    const host = createLocalProcessActorRuntime({ root: join(root, 'host') });
    baseHost = host;
    const recordingHost: ApplicationProcessActorRuntime = {
      ...host,
      async ensure(request) { const handle = await host.ensure(request); handles.push(handle); return handle; },
    };
    harness = openCodeHarnessOnHost({
      host: recordingHost,
      actor: { id: 'product-builder.v1/harness', key: 'repository-one' },
      model: realModel ?? { baseURL: scripted?.baseURL ?? '', modelId: scripted?.modelId ?? '' },
      modelKey,
    });
    const activeHarness = harness;
    const harnessBoundary: ApplicationAgentHarnessProvider = {
      provider: 'opencode', kind: 'opencode-harness-boundary', mode: 'live',
      run: input => activeHarness.run(input),
      cancel: input => activeHarness.cancel(input),
    };
    const authorization = 'code-agent-local-provider-authorization-qualification-only';
    providerServer = await createCodeAgentProviderHttpServer({
      providers: {
        harness: harnessBoundary,
        workspace: createLocalCodeWorkspaceProvider({ root }),
        repository: createLocalSourceRepositoryProvider({ root }),
        process: createLocalProcessRunnerProvider({ root, allow: [process.execPath] }),
      },
      authorization,
    });
    const providers: ApplicationCodeAgentRuntimeProviders = createHttpCodeAgentProviders({
      endpoint: providerServer.origin,
      authorization,
      authorizationSecret: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'code-agent-provider-authorization' }, key: 'token' },
    });
    const application = app('code-agent-local-proof', {
      spec: type({ profile: "'starter' | 'external'" }),
      status: type({ ready: 'boolean' }),
    });
    const Harness = AgentHarness.named('coding');
    const Workspace = CodeWorkspace.named('primary');
    const Repository = SourceRepository.named('primary');
    const Processes = ProcessRunner.named('bounded');
    application.profile(application.installation.spec, 'profile').provide(Harness).starter(() => providers.harness).external(() => providers.harness).exhaustive();
    application.profile(application.installation.spec, 'profile').provide(Workspace).starter(() => providers.workspace).external(() => providers.workspace).exhaustive();
    application.profile(application.installation.spec, 'profile').provide(Repository).starter(() => providers.repository).external(() => providers.repository).exhaustive();
    application.profile(application.installation.spec, 'profile').provide(Processes).starter(() => providers.process).external(() => providers.process).exhaustive();
    const ProductBuilder = application.include(codeAgent('product-builder.v1', {
      identity: application.serviceIdentity('product-builder'),
      model: AI.model('coding', { capabilities: [AI.tools, AI.textInput, AI.textOutput] }),
      harness: Harness,
      workspace: Workspace,
      source: Repository,
      process: Processes,
      validation: [{ executable: process.execPath, arguments: ['-e', 'process.exit(0)'] }],
    }));
    const uninstall = installApplicationCodeAgentRuntimeResolver(() => providers);
    const priorProfile = process.env.ARCHIMANCY_PROFILE_VARIANT;
    process.env.ARCHIMANCY_PROFILE_VARIANT = 'starter';
    const greeting = async () => readFile(join(repositoryRoot, 'app.ts'), 'utf8');
    const instruction = (value: string) => `In app.ts, change the exported greeting string to "${value}". Change nothing else.`;
    const expectGreeting = async (value: string) => {
      if (scripted) expect(await greeting()).toBe(`export const greeting = "${value}";\n`);
      else expect(await greeting()).toContain(`"${value}"`);
    };
    try {
      // Start and prompt.
      scripted?.reply(agentHarnessProposalText({ path: 'app.ts', before: 'export const greeting = "before";\n', after: 'export const greeting = "after-first";\n', summary: 'First update' }));
      const first = await ProductBuilder({ repositoryId: 'repository-one', instruction: instruction('after-first'), idempotencyKey: 'request-one' });
      expect(first, JSON.stringify(first)).toMatchObject({
        status: 'completed',
        workspace: { workspace: 'repository-one' },
        harness: { receipt: { provider: 'opencode', changeCount: 1 } },
        validation: [{ exitCode: 0 }],
      });
      await expectGreeting('after-first');
      expect(handles.map(handle => handle.actor.epoch)).toEqual([1]);

      // Cancel an in-flight turn: nothing is applied.
      const beforeCancel = await greeting();
      scripted?.delay(20_000);
      scripted?.reply(agentHarnessProposalText({ path: 'app.ts', before: beforeCancel, after: 'export const greeting = "must-not-apply";\n', summary: 'Cancelled update' }));
      const requestsBeforeCancel = scripted?.requests.length ?? 0;
      const cancelled = ProductBuilder({ repositoryId: 'repository-one', instruction: instruction('must-not-apply'), idempotencyKey: 'request-cancelled' });
      if (scripted) await until(() => (scripted?.requests.length ?? 0) > requestsBeforeCancel, 60_000);
      else await new Promise(resolve => setTimeout(resolve, 5_000));
      await expect(ProductBuilder.cancel({ repositoryId: 'repository-one', idempotencyKey: 'request-cancelled' })).resolves.toEqual({ status: 'cancelled' });
      await expect(cancelled).resolves.toMatchObject({ status: 'cancelled' });
      expect(await greeting()).toBe(beforeCancel);
      scripted?.delay(0);

      // Restart: kill the server process. The next turn takes a new epoch and reports the recovery.
      const serverPid = await listeningPid(host, handles.at(-1));
      process.kill(serverPid, 'SIGKILL');
      await until(async () => (await host.observe(lastHandle())).phase === 'lost', 10_000);
      const afterCancel = await greeting();
      scripted?.reply(agentHarnessProposalText({ path: 'app.ts', before: afterCancel, after: 'export const greeting = "after-restart";\n', summary: 'Update after restart' }));
      const second = await ProductBuilder({ repositoryId: 'repository-one', instruction: instruction('after-restart'), idempotencyKey: 'request-two' });
      expect(second, JSON.stringify(second)).toMatchObject({
        status: 'completed',
        workspace: { workspace: 'repository-one' },
        harness: { receipt: { provider: 'opencode', changeCount: 1, recoveredEpochs: [2] } },
      });
      await expectGreeting('after-restart');
      expect(handles.map(handle => handle.actor.epoch)).toEqual([1, 2]);

      // The logical actor kept its identity and receipts across the restart.
      const requestsBeforeReplay = scripted?.requests.length ?? 0;
      await expect(ProductBuilder({ repositoryId: 'repository-one', instruction: instruction('after-first'), idempotencyKey: 'request-one' })).resolves.toEqual(first);
      expect(scripted?.requests.length ?? 0).toBe(requestsBeforeReplay);
      if (scripted) expect(scripted.unauthorized).toBe(0);

      // The key is in no result, no config text and no exec environment.
      const key = scripted?.apiKey ?? process.env.ARCHIMANCY_E2E_MODEL_KEY;
      if (key) {
        expect(JSON.stringify([first, second])).not.toContain(key);
        const exec = await host.exec(lastHandle(), { command: [process.execPath, '-e', 'process.stdout.write(JSON.stringify(process.env))'], timeoutMs: 10_000 });
        expect(exec.stdout).not.toContain(key);
      }
    } finally {
      if (priorProfile === undefined) delete process.env.ARCHIMANCY_PROFILE_VARIANT;
      else process.env.ARCHIMANCY_PROFILE_VARIANT = priorProfile;
      uninstall();
    }

    // Cleanup leaves no server process behind.
    const lastPid = await listeningPid(host, handles.at(-1));
    await harness.stop();
    await host.close();
    await until(() => !alive(lastPid), 10_000);
    for (const entry of await readdir(join(root, 'host'))) expect(entry).toMatch(/^[0-9a-f]{24}$/u);
  }, turnTimeout * 4);
});

function lastHandle(): ProcessHandle {
  const handle = handles.at(-1);
  if (!handle) throw new Error('No OpenCode server handle was recorded.');
  return handle;
}

async function listeningPid(host: ApplicationProcessActorRuntime, handle: ProcessHandle | undefined): Promise<number> {
  if (!handle) throw new Error('No OpenCode server handle was recorded.');
  const { port } = new URL((await host.endpoint(handle, 'http')).origin);
  const pid = Number(execFileSync('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).trim().split('\n')[0]);
  if (!Number.isSafeInteger(pid)) throw new Error('The OpenCode server pid was not found.');
  return pid;
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function until(predicate: () => boolean | Promise<boolean>, timeout: number): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the code-agent journey.');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
