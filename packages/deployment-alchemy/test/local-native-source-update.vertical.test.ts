// Real Alchemy config diff/SQLite/Node children; labelled neutral executable
// fixture bytes. Public-issuer emitted-code coverage is in the server test.
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as ConfigProvider from 'effect/ConfigProvider';
import { expect, it, vi } from 'vitest';
import { applicationRuntimeArtifactId, applicationRuntimeEndpointEnvironmentName, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { compileLocalRuntimeWorkloadContributions, localRuntimeRelocatedLaunchIds } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { emitGeneratedApplicationContainer } from '../../compiler/src/application-containers/index.js';
import { bindLocalRuntimeLaunchIdentities, captureLocalRuntimeLaunchIdentity, localRuntimeLaunchRestartIdentity } from '../../compiler/src/local-runtime-launch-identity.js';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';

vi.mock('alchemy/AlchemyContext', async importOriginal => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists the inert context facade.
  const Layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: Layer.succeed(actual.AlchemyContext,
    { dotAlchemy: 'neutral-source-update', dev: true, adopt: false }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({ loadConfigProvider() { throw new Error('No ambient configuration'); } }));
import { applicationProcessProvider, applicationProcessesFromCompiledRuntime } from '../src/application-process-resource.js';
import { createLocalApplicationEnvironment } from '../src/local-application-environment.js';
import { withConfiguredApplicationAlchemyStack } from '../src/application-stack-runtime.js';
import { keepLocalRuntimeLaunches } from '../src/local-postgres-fenced-execution.js';
import { applicationAlchemyState } from '../src/state.js';
import { observeOwnedDarwinProcessBirth } from './fixtures/observe-process-birth.js';

const digest = (value: string): `sha256:${string}` => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const code = (body: string, located = false) => `import {createServer} from 'node:http';
${located ? 'const here=import.meta.url;\n' : ''}const server=createServer((request,response)=>{response.end(request.url==='/ready'?'ready':${JSON.stringify(body)}${located ? "+(here.endsWith('runtime.mjs')?'':'!')" : ''});});
server.listen(Number(process.env.PORT),'127.0.0.1');
process.once('SIGTERM',()=>server.close(()=>process.exit(0)));\n`;
async function port() {
  const server = createServer(); await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing port');
  await new Promise<void>((resolve, reject) => server.close(cause => cause ? reject(cause) : resolve())); return address.port;
}

it.skipIf(process.platform === 'win32')('updates one real child, reuses its caller, then recovers that reused child in the same root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-live-source-update-'));
  const fixture = localRuntimeWorkloadFixture(undefined, undefined, { httpServices: true });
  const servers = fixture.graph.nodes.filter(node => node.kind === 'server').sort((a, b) => a.id.localeCompare(b.id));
  const first = servers[0], second = servers[1]; if (!first || !second) throw new Error('Missing authored HTTP servers');
  const ports = [await port(), await port()];
  const generation = async (name: string, alpha: string) => {
    const artifacts: ApplicationRuntimeArtifact[] = [];
    for (const [index, node] of [first, second].entries()) {
      const directory = join(root, name, String(index)); await mkdir(directory, { recursive: true });
      const source = join(directory, 'runtime.mjs'), bytes = code(index === 0 ? alpha : 'beta-stable'); await writeFile(source, bytes);
      const container = await emitGeneratedApplicationContainer({ graphName: fixture.graph.metadata.name, role: 'http',
        workloadName: node.id, artifactDir: directory, sourcePath: source, sourceDigest: digest(bytes), entrypoint: '/app/runtime.mjs',
        baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}` });
      if (!isShaDigest(container.sourceDigest)) throw new Error('Missing container identity');
      artifacts.push({ role: 'http', nodeId: node.id, name: node.id, source, digest: digest(bytes), container: { ...container, sourceDigest: container.sourceDigest },
        executionNodeIds: [node.id], databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 8080 },
        ...(index === 1 ? { runtimeEndpoints: [{ nodeId: first.id, environmentName: applicationRuntimeEndpointEnvironmentName(first.id) }] } : {}) });
    }
    const proofs = await Promise.all(artifacts.map(artifact => captureLocalRuntimeLaunchIdentity(artifact)));
    if (proofs.some(proof => !proof)) throw new Error('Missing genuine single-entrypoint layout proof');
    const compiled = compileLocalRuntimeWorkloadContributions({ ...fixture, artifacts, cwd: root,
      ports: artifacts.map((artifact, index) => {
        const allocated = ports[index]; if (allocated === undefined) throw new Error('Missing allocated port');
        return { artifactId: applicationRuntimeArtifactId(artifact), port: allocated };
      }) });
    bindLocalRuntimeLaunchIdentities(compiled, artifacts.flatMap((artifact, index) => {
      const identity = proofs[index]; return identity ? [{ artifactId: applicationRuntimeArtifactId(artifact), identity }] : [];
    }));
    return compiled;
  };
  const initial = await generation('one', 'alpha-one');
  let current = initial;
  const environment = createLocalApplicationEnvironment(new Map()); environment.select(current);
  const assertCurrent = async () => {};
  const providers = applicationProcessProvider({ assertCurrent, environment: environment.resolve,
    restartIdentity: props => localRuntimeLaunchRestartIdentity(current, props), diagnostic: () => {} });
  const outputs = Object.fromEntries(initial.processes.flatMap(process => process.dependencyNodeIds).filter(id => !id.startsWith('runtime:'))
    .map(id => [id, 'neutral-provider-ready']));
  try {
    await withConfiguredApplicationAlchemyStack({ name: 'neutral-live-source-update', stage: 'local', force: true, providers,
      runtime: { state: applicationAlchemyState({ root: join(root, 'state') }), configuration: ConfigProvider.fromUnknown({}), dev: true }, assertCurrent }, async stack => {
      const before = await stack.apply(applicationProcessesFromCompiledRuntime(initial, outputs, 0));
      const alphaId = 'runtime:http:' + first.id, betaId = 'runtime:http:' + second.id;
      const alpha = before[alphaId], beta = before[betaId]; if (!alpha || !beta) throw new Error('Missing live children');
      const originalBirth = process.platform === 'darwin' ? await observeOwnedDarwinProcessBirth(beta.pid) : undefined;
      expect(await (await fetch(`http://127.0.0.1:${ports[0]}/value`)).text()).toBe('alpha-one');
      current = await generation('two', 'alpha-two'); environment.select(current);
      const after = await stack.apply(applicationProcessesFromCompiledRuntime(current, outputs, 0));
      expect(after[alphaId]?.pid).not.toBe(alpha.pid);
      expect(after[betaId]?.pid).toBe(beta.pid);
      if (originalBirth) expect(await observeOwnedDarwinProcessBirth(beta.pid)).toEqual(originalBirth);
      expect(await (await fetch(`http://127.0.0.1:${ports[0]}/value`)).text()).toBe('alpha-two');
      expect(await (await fetch(`http://127.0.0.1:${ports[1]}/value`)).text()).toBe('beta-stable');
      expect(await stack.apply(applicationProcessesFromCompiledRuntime(current, outputs, 0))).toEqual(after);
      const reused = after[betaId]; if (!reused) throw new Error('Missing unchanged reused child');
      console.info(JSON.stringify({ fixture: 'neutral-compiler-launch-identity-recovery', original: beta.pid, reused: reused.pid,
        updated: after[alphaId]?.pid, ...(originalBirth ? { unchangedBirth: originalBirth } : {}) }));
      process.kill(reused.pid, 'SIGTERM');
      // A definitive exact-group ESRCH is required. EPERM remains a failure;
      // an exited leader alone cannot authorize reuse or a successor.
      const deadline = performance.now() + 5_000;
      for (;;) {
        try { process.kill(-reused.pid, 0); }
        catch (cause) {
          if (cause instanceof Error && Reflect.get(cause, 'code') === 'ESRCH') break;
          throw cause;
        }
        if (performance.now() >= deadline) throw new Error('NEUTRAL_REUSED_CHILD_GROUP_DRAIN_TIMEOUT');
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      // Match native recovery's explicit root reconciliation generation. The
      // compile-owned layout proof stays the same; no adoption or new API root.
      const recovered = await stack.apply(applicationProcessesFromCompiledRuntime(current, outputs, 1));
      expect(recovered[betaId]?.pid).not.toBe(reused.pid);
      const replacement = recovered[betaId];
      if (originalBirth && replacement) {
        const replacedBirth = await observeOwnedDarwinProcessBirth(replacement.pid);
        expect([replacedBirth.seconds, replacedBirth.microseconds]).not.toEqual([originalBirth.seconds, originalBirth.microseconds]);
      }
      expect(recovered[alphaId]?.pid).not.toBe(after[alphaId]?.pid);
      expect(await (await fetch(`http://127.0.0.1:${ports[0]}/value`)).text()).toBe('alpha-two');
      expect(await (await fetch(`http://127.0.0.1:${ports[1]}/value`)).text()).toBe('beta-stable');
      expect(await stack.apply(applicationProcessesFromCompiledRuntime(current, outputs, 1))).toEqual(recovered);
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60000);

it.skipIf(process.platform === 'win32')('keeps an unchanged child that observes its own location across a new generation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-located-source-update-'));
  const fixture = localRuntimeWorkloadFixture(undefined, undefined, { httpServices: true });
  const servers = fixture.graph.nodes.filter(node => node.kind === 'server').sort((a, b) => a.id.localeCompare(b.id));
  const first = servers[0], second = servers[1]; if (!first || !second) throw new Error('Missing authored HTTP servers');
  const ports = [await port(), await port()];
  // A full recompilation emits every artifact into a new directory. The
  // unchanged child reads import.meta, so it has no relocation proof.
  const generation = async (name: string, alpha: string) => {
    const artifacts: ApplicationRuntimeArtifact[] = [];
    for (const [index, node] of [first, second].entries()) {
      const directory = join(root, name, String(index)); await mkdir(directory, { recursive: true });
      const source = join(directory, 'runtime.mjs'), bytes = index === 0 ? code(alpha) : code('beta-stable', true);
      await writeFile(source, bytes);
      const container = await emitGeneratedApplicationContainer({ graphName: fixture.graph.metadata.name, role: 'http',
        workloadName: node.id, artifactDir: directory, sourcePath: source, sourceDigest: digest(bytes), entrypoint: '/app/runtime.mjs',
        baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}` });
      if (!isShaDigest(container.sourceDigest)) throw new Error('Missing container identity');
      artifacts.push({ role: 'http', nodeId: node.id, name: node.id, source, digest: digest(bytes), container: { ...container, sourceDigest: container.sourceDigest },
        executionNodeIds: [node.id], databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 8080 } });
    }
    expect(await captureLocalRuntimeLaunchIdentity(artifacts[1] as ApplicationRuntimeArtifact)).toBeUndefined(); // typecast: two artifacts were pushed above.
    return compileLocalRuntimeWorkloadContributions({ ...fixture, artifacts, cwd: join(root, name),
      ports: artifacts.map((artifact, index) => {
        const allocated = ports[index]; if (allocated === undefined) throw new Error('Missing allocated port');
        return { artifactId: applicationRuntimeArtifactId(artifact), port: allocated };
      }) });
  };
  const initial = await generation('one', 'alpha-one');
  let current = initial;
  const environment = createLocalApplicationEnvironment(new Map()); environment.select(current);
  const assertCurrent = async () => {};
  const providers = applicationProcessProvider({ assertCurrent, environment: environment.resolve,
    restartIdentity: props => localRuntimeLaunchRestartIdentity(current, props), diagnostic: () => {} });
  const outputs = Object.fromEntries(initial.processes.flatMap(process => process.dependencyNodeIds).filter(id => !id.startsWith('runtime:'))
    .map(id => [id, 'neutral-provider-ready']));
  const read = async (index: number) => (await fetch(`http://127.0.0.1:${ports[index]}/value`)).text();
  try {
    await withConfiguredApplicationAlchemyStack({ name: 'neutral-located-source-update', stage: 'local', force: true, providers,
      runtime: { state: applicationAlchemyState({ root: join(root, 'state') }), configuration: ConfigProvider.fromUnknown({}), dev: true }, assertCurrent }, async stack => {
      const before = await stack.apply(applicationProcessesFromCompiledRuntime(initial, outputs, 0));
      const alphaId = 'runtime:http:' + first.id, betaId = 'runtime:http:' + second.id;
      const alpha = before[alphaId], beta = before[betaId]; if (!alpha || !beta) throw new Error('Missing live children');
      const candidate = await generation('two', 'alpha-two');
      const relocated = localRuntimeRelocatedLaunchIds(initial, candidate);
      expect(relocated).toEqual([betaId]);
      current = keepLocalRuntimeLaunches(initial, candidate, new Set(relocated)); environment.select(candidate);
      expect(current.processes.find(process => process.nodeId === betaId)?.props.args).toEqual([join(root, 'one', '1', 'runtime.mjs')]);
      const after = await stack.apply(applicationProcessesFromCompiledRuntime(current, outputs, 0));
      expect(after[alphaId]?.pid).not.toBe(alpha.pid);
      expect(after[betaId]).toEqual(beta);
      expect(await read(0)).toBe('alpha-two');
      expect(await read(1)).toBe('beta-stable');
      // A later relaunch of the kept declaration rechecks and runs the original bytes.
      process.kill(beta.pid, 'SIGTERM');
      const deadline = performance.now() + 5_000;
      for (;;) {
        try { process.kill(-beta.pid, 0); }
        catch (cause) {
          if (cause instanceof Error && Reflect.get(cause, 'code') === 'ESRCH') break;
          throw cause;
        }
        if (performance.now() >= deadline) throw new Error('NEUTRAL_KEPT_CHILD_GROUP_DRAIN_TIMEOUT');
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      const recovered = await stack.apply(applicationProcessesFromCompiledRuntime(current, outputs, 1));
      expect(recovered[betaId]?.pid).not.toBe(beta.pid);
      expect(await read(1)).toBe('beta-stable');
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60000);

function isShaDigest(value: string): value is `sha256:${string}` { return /^sha256:[a-f0-9]{64}$/u.test(value); }
