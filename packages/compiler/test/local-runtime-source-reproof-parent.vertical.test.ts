import { type SpawnOptions, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplicationHost, app, applicationGraphFor, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { afterEach, expect, it, vi } from 'vitest';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { compileApiLocalApplicationRuntime, localApplicationRuntimeSourceIdentity } from '../src/pipeline/local-application-runtime.js';

const facade = vi.hoisted(() => ({ entry: undefined as string | undefined, options: [] as SpawnOptions[] })); // typecast: Test redirects only the fixed supplier process; no production entry seam.
vi.mock('node:child_process', async importOriginal => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, spawn: (...args: Parameters<typeof spawn>) => {
    const [executable, argv, options] = args;
    if (!Array.isArray(argv) || !facade.entry) throw new Error('Missing neutral supplier artifact producer');
    facade.options.push(options ?? {});
    return original.spawn(executable, [argv[0] ?? '', facade.entry], options);
  } };
});
afterEach(() => { facade.entry = undefined; facade.options.length = 0; });
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const available = process.release.name === 'node' && process.versions.bun === undefined && Number(process.versions.node.split('.')[0]) >= 22 && ['darwin', 'linux'].includes(process.platform);

it.runIf(available).each([
  { mode: 'migration', code: 'LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_MIGRATION_SNAPSHOT_MISMATCH' },
  { mode: 'unconsumed', code: 'LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_WEB_NOT_CONSUMED' },
  { mode: 'web', code: 'LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_FINAL_RUNTIME_SNAPSHOT_MISMATCH' },
])('reaches the actual parent $code before workload lowering', async ({ mode, code }) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-parent-source-reproof-')));
  const entrypoint = join(root, 'app.ts'), sql = join(root, '0000.sql'), server = join(root, '.output/server/index.mjs');
  await writeFile(entrypoint, '// Neutral source descriptor; this artifact producer does not evaluate authoring.');
  await writeFile(sql, 'CREATE TABLE records (id text PRIMARY KEY);');
  await mkdir(join(root, '.output/server'), { recursive: true });
  await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
  const publish = async (source: string) => {
    await writeFile(server, source);
    const artifacts = [{ path: 'server/index.mjs', bytes: Buffer.byteLength(source), digest: sha(source) }];
    await writeFile(join(root, '.archimancy/web-artifacts/server.json'), JSON.stringify({ queryValidationProtocol: jsonSchemaCallableValidationProtocol, apiVersion: 'archimancy.webArtifact/v1alpha1',
      application: 'app.ts', output: '.output', target: 'server', entrypoint: 'server/index.mjs', artifacts,
      digest: 'sha256:' + sha(JSON.stringify(artifacts)) }));
  };
  await publish('export const neutralGeneration = "one";');
  const application = app('neutral-parent-reproof');
  const databaseProvider = Database.postgres.local();
  const binding = application.provide(TransactionalDatabase, databaseProvider);
  const host = ApplicationHost.managed({ name: 'neutral-parent-host' }); application.provide(ApplicationHost, host);
  application.profile('local', profile => { profile.provide(TransactionalDatabase, databaseProvider); profile.provide(ApplicationHost, host); });
  const records = pgTable('records', { id: text('id').primaryKey() });
  const database = application.database.bind('records', { provider: binding, schema: { records }, migrations: { path: './0000.sql' } });
  application.model(records, { name: 'Record', database });
  const graph = applicationGraphFor(application.composition); if (!graph) throw new Error('Missing authored graph');
  const plan = application.implementationPlan('local');
  // Genuine unrelated requirement fixture is unused: all cases must refuse
  // before lowering/issuance. No DTO, claim, credential or effect proof is forged.
  const unused = localRuntimeWorkloadFixture();
  const runtimeIdentity = await localApplicationRuntimeSourceIdentity(graph, entrypoint);
  const producer = join(root, 'supplier.mjs');
  const webSource = 'export const neutralGeneration = "two";';
  const artifacts = [{ path: 'server/index.mjs', bytes: Buffer.byteLength(webSource), digest: sha(webSource) }];
  const webManifest = JSON.stringify({ queryValidationProtocol: jsonSchemaCallableValidationProtocol, apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'app.ts', output: '.output', target: 'server',
    entrypoint: 'server/index.mjs', artifacts, digest: 'sha256:' + sha(JSON.stringify(artifacts)) });
  await writeFile(producer, `import {mkdir,writeFile} from 'node:fs/promises'; import {join} from 'node:path'; import {createHash} from 'node:crypto';
process.once('message',async request=>{const manifest=JSON.stringify({spec:{migrations:[]}});const path=join(request.input.outDir,'typekro','typekro-composition.json');
await mkdir(join(request.input.outDir,'typekro'),{recursive:true});await writeFile(path,manifest,{mode:0o600});
${mode === 'migration' ? `await writeFile(${JSON.stringify(sql)},'CREATE TABLE records (id text PRIMARY KEY, changed boolean);');` : ''}
${mode === 'web' ? `await writeFile(${JSON.stringify(server)},${JSON.stringify(webSource)});await writeFile(${JSON.stringify(join(root, '.archimancy/web-artifacts/server.json'))},${JSON.stringify(webManifest)});` : ''}
process.send({apiVersion:request.apiVersion,nonce:request.nonce,binding:request.binding,kind:'result',ok:true,result:{manifestJsonPath:path,
manifestDigest:'sha256:'+createHash('sha256').update(manifest).digest('hex'),consumedWeb:${mode !== 'unconsumed'},privateConfigurationFiles:[],privateCredentialRegistrations:[],capturedHostMembers:[]}});});`);
  facade.entry = producer;
  try {
    await expect(compileApiLocalApplicationRuntime({ entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
      configurationEnvironment: {}, graph, plan, requirements: unused.requirements, requirementsDigest: unused.requirementsDigest,
      sourceBundleDigest: 'sha256:' + sha('neutral'), sourceGraphDigest: digestApplicationDeploymentValue(graph), sourcePlanDigest: digestApplicationDeploymentValue(plan),
      expectedRuntimeSourceIdentity: runtimeIdentity, localRuntimeCompilerHostPolicy: { heapMiB: 64, timeoutMs: 5000 } })).rejects.toMatchObject({ code });
    expect(facade.options).toHaveLength(1); expect(facade.options[0]?.detached).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 15000);
