// Neutral public-profile fixture: source emission only, no SQL/provider effects or real credentials.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';

it.each(['http', 'task'])('registers selected Local %s query-admission secrets before the receiver starts', async branch => {
  const entrypoint = new URL(branch === 'task' ? './fixtures/local-native-task-query-admission-readers.ts' : './fixtures/local-native-query-admission-readers.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'readApplication', { profile: 'reader-local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const root = await mkdtemp(join(tmpdir(), 'neutral-query-admission-readers-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph: discovered.value.graph, outDir: root, entrypoint, executionTarget: 'local' });
    const receiver = artifacts.find(artifact => artifact.nodeId === 'gateway.entries-http-query-receiver');
    if (!receiver) throw new Error('Missing genuine inferred HTTP-query receiver');
    const source = await readFile(join(dirname(receiver.sourcePath), 'gateway.generated.ts'), 'utf8');
    expect(source).toContain('verifyApplicationHttpQueryAdmission');
    expect(source).toContain('admissionSecret: requiredEnv("ARCHIMANCY_INTERNAL_OPERATION_SECRET")');
    expect(receiver.requiredNativeEnvironment?.environmentNames).toContain('ARCHIMANCY_INTERNAL_OPERATION_SECRET');
    if (branch === 'task') {
      expect(source).toContain('cursorSecret: requiredEnv("ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET")');
      expect(receiver.requiredNativeEnvironment?.environmentNames).toContain('ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET');
    } else expect(receiver.requiredNativeEnvironment?.environmentNames).not.toContain('ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET');
    expect(receiver.requiredNativeEnvironment?.environmentNames).not.toContain('ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60000);

it('keeps a genuine Kubernetes HTTP-query receiver outside the native required-reader manifest', async () => {
  const entrypoint = new URL('./fixtures/local-native-query-admission-readers.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'readApplication', { profile: 'reader-cluster' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const root = await mkdtemp(join(tmpdir(), 'neutral-cloud-query-reader-control-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph: discovered.value.graph, outDir: root, entrypoint, executionTarget: 'kubernetes' });
    const receiver = artifacts.find(artifact => artifact.nodeId === 'gateway.entries-http-query-receiver');
    if (!receiver) throw new Error('Missing genuine cloud query receiver');
    expect(receiver).not.toHaveProperty('requiredNativeEnvironment');
    const source = await readFile(join(dirname(receiver.sourcePath), 'gateway.generated.ts'), 'utf8');
    expect(source).toContain('verifyApplicationHttpQueryAdmission');
    expect(source).toContain('admissionSecret: requiredEnv("ARCHIMANCY_INTERNAL_OPERATION_SECRET")');
    expect(JSON.stringify(receiver.resources)).toContain('secretKeyRef');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60000);

// Agent tool placement isolates the internal reader: neither HTTP nor task admission can register it.
it('registers the Local internal-placement secret through a genuine public agent query route', async () => {
  const entrypoint = new URL('./fixtures/local-native-internal-placement-readers.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value.graph;
  const query = graph.nodes.find(node => node.kind === 'query');
  if (query?.kind !== 'query' || !query.database) throw new Error('Missing selected query database');
  const root = await mkdtemp(join(tmpdir(), 'neutral-internal-placement-readers-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint, executionTarget: 'local' });
    const receiver = artifacts.find(artifact => artifact.nodeId === 'gateway.reader-tool-receiver');
    if (!receiver) throw new Error('Missing public agent placement receiver');
    const source = await readFile(join(dirname(receiver.sourcePath), 'gateway.generated.ts'), 'utf8');
    expect(source).toContain('const internalOperationHandler = createApplicationInternalOperationHandler({');
    expect(source).toContain('secret: requiredEnv("ARCHIMANCY_INTERNAL_OPERATION_SECRET")');
    expect(source).not.toContain('verifyApplicationHttpQueryAdmission');
    expect(source).not.toContain('verifyApplicationTaskQueryAdmission');
    expect(receiver.requiredNativeEnvironment).toEqual({ apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1',
      coverage: 'compiler-registered-readers', environmentNames: ['ARCHIMANCY_CONTEXT_SECRET', 'ARCHIMANCY_CURSOR_SECRET',
        'ARCHIMANCY_INTERNAL_OPERATION_SECRET', query.database.connectionEnvName].sort() });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60000);
