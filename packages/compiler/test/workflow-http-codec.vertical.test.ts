import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { app, applicationGraphFor, IdentityProvider, Observability, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { validateApplicationAdmissionContextV1 } from '@archimancy/core';
import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime';
import { expect, it } from 'vitest';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
const compilerTestEntrypoint = new URL('./workflow-http-codec.vertical.test.ts', import.meta.url).pathname;

it.each([false, true])('initializes the workflow admission codec with observability=%s', async enabled => {
  const application = app('workflow-codec');
  const records = pgTable('workflow_codec_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('main', { schema: { records } });
  application.model(records, { name: 'Record', database });
  application.provide(WorkflowGateway, WorkflowGateway.local());
  application.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter', application: 'workflow-codec', subject: 'operator',
    audience: ['workflow-codec'], catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
  }));
  if (enabled) application.provide(Observability, Observability.local());
  const begin = application.workflow('resource.begin.v1', {
    input: type({ id: 'string' }), output: type({ accepted: 'boolean' }),
  }, async () => ({ accepted: true }));
  application.http('api').post('begin', '/begin', {
    input: type({ id: 'string' }), output: type({ accepted: 'boolean' }),
    __generatedCalls: [begin], __generatedBindings: { begin },
  }, async ({ input }) => begin(input)).public();
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected application graph.');
  const directory = await mkdtemp(join(tmpdir(), 'workflow-http-codec-'));
  try {
    await emitGeneratedApplicationHttpServers({ graph, outDir: directory,
      entrypoint: compilerTestEntrypoint, executionTarget: 'local' });
    const source = await readFile(join(directory, 'api', 'http.generated.ts'), 'utf8');
    const start = source.indexOf('const workflowGatewayAdmission =');
    const end = source.indexOf('\nfunction workflowMetadata', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    // Execute the emitted initializer with the actual codec implementation.
    // This isolates startup binding resolution; it is not an HTTP journey proof.
    const codec = runInNewContext(`${source.slice(start, end)}; workflowGatewayAdmission`, {
      createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider,
      requiredEnv: () => 'test-workflow-codec-key-with-at-least-32-bytes',
      validateApplicationAdmissionContextV1,
      ...(enabled ? { observeApplicationRuntimeIntegrityEnvelope: () => undefined } : {}),
    });
    expect(typeof codec.sign).toBe('function');
    expect(typeof codec.verify).toBe('function');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
