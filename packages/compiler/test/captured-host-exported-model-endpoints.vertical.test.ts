import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationGraph } from '@archimancy/core';
import { applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { expect, it } from 'vitest';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { emitGeneratedLocalApplicationHost } from '../src/application-host/local.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

it('retains the Vite exported-model internal receiver requirement in captured Local host metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-captured-export-endpoint-'));
  const schema = { jsonSchema: { type: 'object' } };
  // typecast: Neutral declared compiler graph models the exported command and internal generated receiver; no provider effects or app credentials.
  const graph = { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'neutral-export-host' },
    nodes: [
      { id: 'provider.host', name: 'host', kind: 'provider', interface: 'ApplicationHost', stability: 'experimental', implementation: 'managed-application-host', config: { host: { port: 3000 } } },
      { id: 'model.Record', name: 'Record', kind: 'model', stability: 'stable', common: { operations: [{ transport: 'command', publicId: 'record.create.v1' }] } },
      { id: 'command.record.create.v1', name: 'record.create.v1', kind: 'command', stability: 'stable', model: { nodeId: 'model.Record' }, input: schema, output: schema },
      { id: 'gateway.tool-receiver', name: 'tool-receiver', kind: 'gateway', stability: 'experimental', materialization: 'generatedDeployment', visibility: 'internal',
        queries: [], subscriptions: [], commands: [{ command: { nodeId: 'command.record.create.v1' } }],
        deployment: { namespace: 'neutral', port: 8080, image: 'neutral.invalid/receiver:test' } },
    ], edges: [], providerRequirements: [], providerBindings: [],
  } as unknown as ApplicationGraph;
  const modelExports = [{ name: 'Record', modelName: 'Record' }], key = applicationRuntimeEndpointEnvironmentName('gateway.tool-receiver');
  try {
    const producer = generatedApplicationFetchGatewayModules(graph, { modelExports });
    expect(producer?.runtimeEndpoints).toContainEqual({ nodeId: 'gateway.tool-receiver', environmentName: key });
    expect(generatedApplicationFetchGatewayModules(graph)?.runtimeEndpoints ?? []).not.toContainEqual({ nodeId: 'gateway.tool-receiver', environmentName: key });
    await mkdir(join(root, '.output/server'), { recursive: true }); await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
    const bytes = 'export const authoredServer = true;', entry = 'server/index.mjs';
    await writeFile(join(root, '.output', entry), bytes);
    const files = [{ path: entry, bytes: Buffer.byteLength(bytes), digest: createHash('sha256').update(bytes).digest('hex') }];
    await writeFile(join(root, '.archimancy/web-artifacts/server.json'), JSON.stringify({ queryValidationProtocol: jsonSchemaCallableValidationProtocol, apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'app.ts', target: 'server', output: '.output', entrypoint: entry,
      digest: 'sha256:' + createHash('sha256').update(JSON.stringify(files)).digest('hex'), artifacts: files }));
    const emitted = await emitGeneratedLocalApplicationHost({ graph, modelExports, entrypoint: join(root, 'app.ts'), outDir: join(root, 'compiled') });
    expect(emitted?.runtimeEndpoints).toContainEqual({ nodeId: 'gateway.tool-receiver', environmentName: key });
    expect(await readFile(join(root, 'compiled/context', entry), 'utf8')).toBe(bytes);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('threads genuine discovered exported models through the public Local pipeline into captured host endpoint slots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-public-host-export-'));
  const entrypoint = join(root, 'app.ts');
  try {
    const template = await readFile(new URL('./fixtures/captured-exported-model-app.ts', import.meta.url), 'utf8');
    await writeFile(entrypoint, template);
    await cp(new URL('./fixtures/native-query-get-migrations', import.meta.url), join(root, 'drizzle'), { recursive: true });
    await mkdir(join(root, '.output/server'), { recursive: true }); await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
    const bytes = 'export const actualCapturedServer = true;', entry = 'server/index.mjs';
    await writeFile(join(root, '.output', entry), bytes);
    const files = [{ path: entry, bytes: Buffer.byteLength(bytes), digest: createHash('sha256').update(bytes).digest('hex') }];
    await writeFile(join(root, '.archimancy/web-artifacts/server.json'), JSON.stringify({ queryValidationProtocol: jsonSchemaCallableValidationProtocol, apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'app.ts', target: 'server', output: '.output', entrypoint: entry,
      digest: 'sha256:' + createHash('sha256').update(JSON.stringify(files)).digest('hex'), artifacts: files }));
    const result = await compileTypeKroComposition({ entrypoint, compositionName: 'exportedModelHostProof', outDir: join(root, 'compiled'), executionTarget: 'local', artifactStorage: { retention: 'ephemeral' },
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true,
        allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } } });
    if (!result.ok) throw new Error(result.error.message);
    const manifest = JSON.parse(await readFile(join(root, 'compiled/typekro/typekro-composition.json'), 'utf8'));
    const receiver = result.value.artifacts.reactiveArtifacts.find(artifact => artifact.nodeId === 'gateway.researcher-tool-receiver');
    if (!receiver) throw new Error('Missing genuinely inferred tool receiver');
    expect(manifest.spec.applicationHost.localRuntime.runtimeEndpoints).toContainEqual({ nodeId: receiver.nodeId, environmentName: applicationRuntimeEndpointEnvironmentName(receiver.nodeId) });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120000);
