// Real host inference/emission and owned fixture files; no esbuild, Worker,
// Kubernetes API, application process or provider effects.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ApplicationGraph } from '@archimancy/core';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { expect, it } from 'vitest';
import { applicationGraphWithInferredApplicationHost, emitGeneratedApplicationHost } from '../src/application-host/index.js';

const code = 'APPLICATION_WEB_SCHEMA_VALIDATION_ARTIFACT_VERSION_UNSUPPORTED';
function graph(host: boolean): ApplicationGraph {
  return { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph',
    metadata: { name: 'neutral-host', namespace: 'neutral-host' },
    nodes: host ? [{ id: 'provider.ApplicationHost', kind: 'provider', name: 'ApplicationHost', stability: 'stable',
      interface: 'ApplicationHost', implementation: 'kubernetes-application-host',
      config: { host: { kind: 'kubernetes-application-host', namespace: 'neutral-host', port: 3000 } } }] : [],
    edges: [], providerRequirements: [], providerBindings: [],
    compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] } };
}
async function fixture(protocol: string | undefined, executable: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-web-schema-version-'));
  const source = 'export const ready=true;', digest = 'sha256:' + createHash('sha256').update(source).digest('hex');
  const outDir = join(root, 'out');
  await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
  await mkdir(join(outDir, 'context'), { recursive: true });
  await writeFile(join(outDir, 'context/sentinel'), 'untouched');
  if (executable) { await mkdir(join(root, 'dist'), { recursive: true }); await writeFile(join(root, 'dist/server.mjs'), source); }
  await writeFile(join(root, '.archimancy/web-artifacts/server.json'), JSON.stringify({
    apiVersion: 'archimancy.webArtifact/v1alpha1', ...(protocol === undefined ? {} : { queryValidationProtocol: protocol }),
    application: 'app.ts', output: 'dist', target: 'server', entrypoint: 'server.mjs', digest,
    artifacts: [{ path: 'server.mjs', bytes: Buffer.byteLength(source), digest: digest.slice('sha256:'.length) }] }));
  return { root, source, outDir, entrypoint: join(root, 'app.ts'), close: () => rm(root, { recursive: true, force: true }) };
}

it.each([undefined, 'archimancy.jsonSchemaCallable/v2', 'future\nprivate-value'])('refuses stale host inference and Kubernetes emission before executable access/output mutation (%s)', async protocol => {
  const f = await fixture(protocol, false);
  try {
    for (const run of [() => applicationGraphWithInferredApplicationHost(graph(false), f.entrypoint),
      () => emitGeneratedApplicationHost({ graph: graph(true), entrypoint: f.entrypoint, outDir: f.outDir })]) {
      await expect(run()).rejects.toMatchObject({ code, message: code });
    }
    expect(await readFile(join(f.outDir, 'context/sentinel'), 'utf8')).toBe('untouched');
  } finally { await f.close(); }
});

it('accepts a current no-query host through real Kubernetes emission and preserves artifact bytes', async () => {
  const f = await fixture(jsonSchemaCallableValidationProtocol, true);
  try {
    expect((await applicationGraphWithInferredApplicationHost(graph(false), f.entrypoint)).nodes).toHaveLength(1);
    const resources = await emitGeneratedApplicationHost({ graph: graph(true), entrypoint: f.entrypoint, outDir: f.outDir });
    expect(resources.some(resource => resource.kind === 'Deployment')).toBe(true);
    expect(await readFile(join(f.outDir, 'context/server.mjs'), 'utf8')).toBe(f.source);
    await writeFile(join(f.root, 'dist/server.mjs'), 'changed');
    await expect(emitGeneratedApplicationHost({ graph: graph(true), entrypoint: f.entrypoint, outDir: f.outDir })).rejects.toThrow('digest does not match');
  } finally { await f.close(); }
});
