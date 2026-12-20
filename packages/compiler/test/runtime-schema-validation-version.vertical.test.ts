// Real manifest, bytes and inventory; parser is an inert observer. No compiler,
// esbuild service, Worker, application child, provider or execution grant runs.
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { expect, it, vi } from 'vitest';
import { readLocalApplicationHostArtifact, readLocalApplicationHostCommand, readLocalRuntimeArtifacts } from '../src/pipeline/runtime-artifact-inventory.js';

const parser = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../src/pipeline/local-runtime-entrypoint-validation.js', () => ({
  async assertLocalRuntimeEntrypoint() { parser.calls++; },
  async assertLocalRuntimeEntrypoints(inputs: readonly unknown[]) { parser.calls += inputs.length; },
}));
const code = 'LOCAL_RUNTIME_SCHEMA_VALIDATION_ARTIFACT_VERSION_UNSUPPORTED';
const families = ['processors', 'lakehousePublishers', 'workflows', 'reactive', 'agents', 'http', 'mcp', 'jobs'];
async function fixture(protocol: string | undefined, family: string, files = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-validator-version-')));
  const source = 'export const inert=true;', digest = `sha256:${createHash('sha256').update(source).digest('hex')}`;
  if (files) await writeFile(join(root, 'runtime.mjs'), source);
  const entry = { name: 'neutral', nodeId: 'runtime.neutral', source: 'runtime.mjs', digest,
    executionNodeIds: ['runtime.neutral'], databaseConsumerNodeIds: [] };
  const host = { nodeId: 'provider.host', frameworkCredentials: [], databaseConsumerNodeIds: [], localRuntime: {
    source: entry.source, digest, readiness: { path: '/ready', port: 3000 }, runtimeEndpoints: [],
  } };
  const spec = { ...(protocol === undefined ? {} : { runtimeSchemaValidationProtocol: protocol }),
    ...(family === 'applicationHost' ? { applicationHost: host } : family === 'operators'
      ? { operators: [{ name: 'neutral', manifest: 'operator.json' }] } : { [family]: [entry] }) };
  if (files && family === 'operators') await writeFile(join(root, 'operator.json'), JSON.stringify({ spec: { bundle: {
    artifacts: [{ kind: 'javascript-bundle', path: 'runtime.mjs', digest }],
  } } }));
  const manifest = join(root, 'bundle.json');
  await writeFile(manifest, JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle', spec }));
  return { root, manifest, close: () => rm(root, { recursive: true, force: true }) };
}

it.each([...families, 'operators', 'managedModels'])('refuses missing/old/unknown %s validator cohorts before executable access or parser work', async family => {
  for (const protocol of [undefined, 'archimancy.jsonSchemaCallable/v1', 'archimancy.jsonSchemaCallable/v2', 'archimancy.jsonSchemaCallable/v3', 'future\nprivate-value']) {
    const f = await fixture(protocol, family, false), before = parser.calls;
    try {
      await expect(readLocalRuntimeArtifacts(f.manifest, f.root)).rejects.toThrow(code);
      expect(parser.calls).toBe(before);
    } finally { await f.close(); }
  }
});

it.each(families)('accepts current %s metadata through the real digest/membership inventory', async family => {
  const f = await fixture(jsonSchemaCallableValidationProtocol, family), before = parser.calls;
  try {
    const artifacts = await readLocalRuntimeArtifacts(f.manifest, f.root);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.source).toBe(join(f.root, 'runtime.mjs'));
    expect(artifacts[0]?.databaseConsumerNodeIds).toEqual([]);
    expect(parser.calls).toBe(before + 1);
    await writeFile(join(f.root, 'runtime.mjs'), 'changed bytes');
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root)).rejects.toThrow('digest mismatch');
  } finally { await f.close(); }
});

it('guards imported host artifact and command readers before missing executable files', async () => {
  for (const protocol of [undefined, 'archimancy.jsonSchemaCallable/v2']) {
    const f = await fixture(protocol, 'applicationHost', false), before = parser.calls;
    try {
      await expect(readLocalApplicationHostArtifact(f.manifest, f.root)).rejects.toThrow(`${code}: family=application-host`);
      await expect(readLocalApplicationHostCommand(f.manifest, f.root)).rejects.toThrow(`${code}: family=application-host`);
      expect(parser.calls).toBe(before);
    } finally { await f.close(); }
  }
});

it('accepts a current host in both readers while preserving exact byte integrity', async () => {
  const f = await fixture(jsonSchemaCallableValidationProtocol, 'applicationHost');
  try {
    expect(await readLocalApplicationHostArtifact(f.manifest, f.root)).toMatchObject({ role: 'http', nodeId: 'provider.host' });
    expect(await readLocalApplicationHostCommand(f.manifest, f.root)).toEqual({ command: 'node', args: [join(f.root, 'runtime.mjs')] });
    await writeFile(join(f.root, 'runtime.mjs'), 'changed bytes');
    await expect(readLocalApplicationHostCommand(f.manifest, f.root)).rejects.toThrow('digest mismatch');
  } finally { await f.close(); }
});

it('keeps empty bundles compatible without inventing a JavaScript validator cohort', async () => {
  const f = await fixture(undefined, 'reactive', false);
  try {
    await writeFile(f.manifest, JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
      spec: { operators: [], workflows: [], reactive: [] } }));
    expect(await readLocalRuntimeArtifacts(f.manifest, f.root)).toEqual([]);
    expect(await readLocalApplicationHostArtifact(f.manifest, f.root)).toBeUndefined();
  } finally { await f.close(); }
});

it('does not echo an untrusted incompatible marker in the refusal', async () => {
  const f = await fixture('future\nprivate-value', 'workflows', false);
  try {
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root)).rejects.toMatchObject({ code, family: 'workflow', message: `${code}: family=workflow` });
    try { await readLocalRuntimeArtifacts(f.manifest, f.root); }
    catch (error) { expect(String(error)).not.toContain('private-value'); }
  } finally { await f.close(); }
});

it('guards the operator JavaScript dispatcher while preserving its digest-verified inventory', async () => {
  const f = await fixture(jsonSchemaCallableValidationProtocol, 'operators');
  try {
    expect(await readLocalRuntimeArtifacts(f.manifest, f.root)).toEqual([expect.objectContaining({ role: 'operator', nodeId: 'operator.neutral' })]);
    await writeFile(join(f.root, 'runtime.mjs'), 'changed dispatcher');
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root)).rejects.toThrow('digest mismatch');
  } finally { await f.close(); }
});
