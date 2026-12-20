// Maintained OCI emission over labelled neutral JavaScript; no workload effects.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { type ApplicationRuntimeArtifact, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { bindLocalRuntimeLaunchIdentities, captureLocalRuntimeLaunchIdentity, localRuntimeLaunchRestartIdentity } from '../src/local-runtime-launch-identity.js';

async function artifact(root: string, name: string, source: string): Promise<ApplicationRuntimeArtifact> {
  const directory = join(root, name); await mkdir(directory, { recursive: true });
  const path = join(directory, 'runtime.mjs'); await writeFile(path, source);
  const digest: `sha256:${string}` = `sha256:${createHash('sha256').update(source).digest('hex')}`;
  const container = await emitGeneratedApplicationContainer({ graphName: 'neutral-layout', workloadName: name,
    role: 'http', artifactDir: directory, sourcePath: path, sourceDigest: digest, entrypoint: '/app/runtime.mjs',
    baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}` });
  if (!isShaDigest(container.sourceDigest)) throw new Error('Missing container identity');
  return { nodeId: 'server.alpha', name: 'alpha', role: 'http', source: path, digest, container: { ...container, sourceDigest: container.sourceDigest },
    executionNodeIds: ['server.alpha'], databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 8080 } };
}

it.each([
  "import './helper.mjs';",
  "const key='./helper.mjs'; await import(key);",
  "console.log(import.meta.url);",
  "console.log(process.cwd());",
  "console.log(process.argv);",
  "process.getBuiltinModule('fs').readFileSync('./asset');",
  "const loader=process.getBuiltinModule;",
  "process.binding('fs');",
  "process._linkedBinding('native');",
  "process.dlopen({}, './addon.node');",
  "process.loadEnvFile('./runtime.conf');",
  "import execution from 'node:process'; console.log(execution.cwd());",
  "import {createRequire} from 'node:module'; const loader=createRequire('file:///tmp/a.mjs');",
  "eval('process.argv');",
  "const execution=globalThis['process'];",
  "import {readFile} from 'node:fs/promises'; await readFile('./state.json','utf8');",
  "import fs from 'fs'; fs.readFileSync('./state.json');",
  "import fs from 'node:fs'; fs.readFileSync('./state.json');",
  "import {readFile} from 'fs/promises'; await readFile('./state.json');",
  "import {spawn} from 'node:child_process'; spawn('./child');",
  "import {Worker} from 'node:worker_threads'; new Worker('./child.js');",
  "import {resolve} from 'node:path'; console.log(resolve('.'));",
  "import path from 'path'; console.log(path.resolve('.'));",

])('keeps the full launch path for unsupported location use: %s', async source => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-launch-fallback-'));
  try { expect(await captureLocalRuntimeLaunchIdentity(await artifact(root, 'entry', source))).toBeUndefined(); }
  finally { await rm(root, { recursive: true, force: true }); }
});

it('binds immutable layout identity only to genuine compiler workloads and re-proves layout before reuse', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-launch-proof-'));
  try {
    const emitted = await artifact(root, 'one', "import {createServer} from 'node:http'; export const body='stable';");
    const receipt = await captureLocalRuntimeLaunchIdentity(emitted); if (!receipt) throw new Error('Missing layout proof');
    const fixture = localRuntimeWorkloadFixture(undefined, undefined, { httpServices: true });
    const workloads = compileLocalRuntimeWorkloadContributions({ ...fixture, artifacts: [emitted], cwd: root,
      ports: [{ artifactId: applicationRuntimeArtifactId(emitted), port: 24390 }] });
    const process = workloads.processes[0]; if (!process) throw new Error('Missing compiler process');
    expect(await localRuntimeLaunchRestartIdentity(workloads, process.props)).toBeUndefined();
    expect(() => bindLocalRuntimeLaunchIdentities(workloads, [{ artifactId: applicationRuntimeArtifactId(emitted), identity: { ...receipt } }])).toThrow('UNISSUED');
    bindLocalRuntimeLaunchIdentities(workloads, [{ artifactId: applicationRuntimeArtifactId(emitted), identity: receipt }]);
    expect(await localRuntimeLaunchRestartIdentity(workloads, process.props)).toMatch(/^sha256:/u);
    expect(await localRuntimeLaunchRestartIdentity(structuredClone(workloads), process.props)).toBeUndefined();
    expect(await captureLocalRuntimeLaunchIdentity({ ...emitted, privateConfigurationDelivery: 'environment' })).toBeUndefined();
    if (!emitted.container) throw new Error('Missing container layout');
    const originalDockerfile = await readFile(emitted.container.dockerfilePath);
    await writeFile(emitted.container.dockerfilePath, 'FROM changed');
    await expect(localRuntimeLaunchRestartIdentity(workloads, process.props)).rejects.toThrow('LAYOUT_CHANGED');
    await writeFile(emitted.container.dockerfilePath, originalDockerfile);
    await writeFile(emitted.source, 'export const changed=true;');
    await expect(localRuntimeLaunchRestartIdentity(workloads, process.props)).rejects.toThrow('LAYOUT_CHANGED');
  } finally { await rm(root, { recursive: true, force: true }); }
});

function isShaDigest(value: string): value is `sha256:${string}` { return /^sha256:[a-f0-9]{64}$/u.test(value); }

it('accepts an ordinary static scope-map key without allowing a real global reference', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-launch-scope-map-'));
  try {
    expect(await captureLocalRuntimeLaunchIdentity(await artifact(root, 'literal', 'export const scopes = { global: 1 };'))).toBeDefined();
    expect(await captureLocalRuntimeLaunchIdentity(await artifact(root, 'reference', 'export const scopes = { global: global };'))).toBeUndefined();
    expect(await captureLocalRuntimeLaunchIdentity(await artifact(root, 'computed', 'export const scopes = { [global]: 1 };'))).toBeUndefined();
    expect(await captureLocalRuntimeLaunchIdentity(await artifact(root, 'shorthand', 'export const scopes = { global };'))).toBeUndefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});
