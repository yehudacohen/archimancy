import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import * as core from '@archimancy/core';
import { nodeConstantTimeTextEqual, nodeKeyedDigestHex } from '@archimancy/runtime/node-integrity';
import { decodeHatchetWorkflowTransportInput, encodeHatchetWorkflowTransportInput } from '@archimancy/runtime-hatchet';
import { expect, test } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { applicationCommandPrincipalValues } from '../../archimancy/src/command-principal.js';
import { applicationRelationalChangeScopes } from '../../archimancy/src/relational-runtime.js';
import { applicationWorkflowCausalPrincipalMetadata, applicationWorkflowDeliveryProofMetadata } from '../../archimancy/src/workflow-runtime.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

test('emitted workflow edit restores missing change scopes from admitted context and preserves existing scopes', async () => {
  const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-workflow-context-'));
  try {
    await mkdir(join(directory, 'migrations'));
    await writeFile(join(directory, 'migrations/0001.sql'), 'CREATE TABLE records (id text PRIMARY KEY);');
    await writeFile(join(directory, 'application.ts'), `
import { app, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
const application = app('workflow-context', { namespace: 'workflow-context' });
application.provide(WorkflowEngine, WorkflowEngine.hatchet({ provision: false,
  namespace: 'workflow-context', hostPort: 'hatchet:7070', apiUrl: 'http://hatchet:8080',
  workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'worker', namespace: 'workflow-context' } }));
const records = pgTable('records', { id: text('id').primaryKey() });
const database = application.database.postgres('records', { schema: { records }, migrations: { path: './migrations' } });
const Record = application.model(records, { name: 'Record', database });
application.workflow('records.edit.v1', { input: type({ id: 'string' }), output: type({ id: 'string' }) },
 { authority: [Record.create.all()], principal: input => ({ id: 'writer:' + input.id, claims: {}, authorizationVersion: 'v1' }) },
 async input => { await Record.edit(input.id, async () => { await Record.create(input); }); return input; });
export const contextApplication = application.composition;
`);
    const result = await compileTypeKroComposition({
      entrypoint: join(directory, 'application.ts'), compositionName: 'contextApplication',
      outDir: join(directory, 'dist'), runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const artifact = result.value.artifacts.workflowArtifacts[0];
    if (!artifact) throw new Error('Missing workflow artifact');
    const source = await readFile(join(dirname(artifact.sourcePath), 'workflow-worker.generated.ts'), 'utf8');
    expect(source).toMatch(/functionNativeTaskReadClients\([^\n]+context, delivery\.metadata\)/);
    expect(source).toMatch(/functionNativeTaskRuntime\([^\n]+context, principal, delivery\.metadata, validInput\)/);
    expect(source).toContain('lifecycleEvents: transaction.lifecycleEvents');
    expect(source).toContain('lifecycleEvents: {"consumedOnly":true}');
    expect(source).not.toContain('models.Record.updated.v1');
    expect(source).not.toContain('models.Record.deleted.v1');
    const functionSource = (name: string) => {
      const begin = source.indexOf(`function ${name}(`);
      if (begin < 0) throw new Error(`Missing ${name}`);
      return source.slice(begin, source.indexOf('\n}\n', begin) + 3);
    };
    const deliveryStart = source.indexOf('const verifiedWorkflowMetadata =');
    const deliveryEnd = source.indexOf('function workflowTelemetryBoundary(', deliveryStart);
    const reads: unknown[] = [];
    const writes: unknown[] = [];
    const runtimeBindings = {
      ...core, createHash, nodeKeyedDigestHex, nodeConstantTimeTextEqual,
      decodeHatchetWorkflowTransportInput, encodeHatchetWorkflowTransportInput,
      applicationWorkflowCausalPrincipalMetadata, applicationWorkflowDeliveryProofMetadata,
      requiredEnv: () => 'delivery-integrity-qualified-test-secret',
      functionNativeTaskTransactions: { handler: { databaseUrl: 'isolated-db', models: [] } },
      applicationPostgresModelReadClients: (...args: unknown[]) => { reads.push(args); return {}; },
      functionNativePostgresModelTransactionRuntime: (execution: () => unknown) => ({ edit: (request: unknown) => { writes.push([execution(), request]); return {}; } }),
      functionNativeTaskCommandContext: (delivery: { trustedContext: unknown }) => delivery.trustedContext,
    };
    const runtime = new Function(...Object.keys(runtimeBindings), `${source.slice(deliveryStart, deliveryEnd)}
      ${functionSource('functionNativeTaskReadClients')}
      ${functionSource('functionNativeTaskRuntime')}
      return { authenticatedWorkflowMetadata, workflowDelivery, metadata, functionNativeTaskReadClients, functionNativeTaskRuntime };`)(...Object.values(runtimeBindings));
    const original = { trustedContext: { values: { ownerId: 'original-owner' }, digest: 'original-digest' } };
    const carrier = encodeHatchetWorkflowTransportInput({ id: 'original-record' }, runtime.authenticatedWorkflowMetadata('records.edit.v1', { id: 'original-record' }, original));
    let metadataReads = 0;
    const providerContext = { stepRunId: () => 'retained-step', retryCount: () => 2,
      additionalMetadata: () => { metadataReads += 1; return { 'archimancy.trusted-context': JSON.stringify({ values: { ownerId: 'provider-copy' }, digest: 'unverified' }) }; } };
    const delivered = runtime.workflowDelivery(carrier, providerContext, 'records.edit.v1');
    const readsAfterVerification = metadataReads;
    runtime.functionNativeTaskReadClients('handler', providerContext, delivered.metadata);
    runtime.functionNativeTaskRuntime('handler', providerContext, undefined, delivered.metadata, { id: 'original-record' }).edit({ identity: 'original-record' });
    expect(metadataReads).toBe(readsAfterVerification);
    expect(reads[0]).toEqual(['isolated-db', [], original.trustedContext]);
    expect(writes[0]).toMatchObject([{ delivery: { id: 'handler:retained-step', attempt: 3, context: original.trustedContext } }, { identity: 'original-record' }]);
    expect(() => runtime.functionNativeTaskReadClients('handler', providerContext, { ...delivered.metadata })).toThrow('integrity-required');
    expect(() => runtime.functionNativeTaskRuntime('handler', providerContext, undefined, { ...delivered.metadata }, { id: 'original-record' })).toThrow('integrity-required');
    expect(reads).toHaveLength(1); expect(writes).toHaveLength(1);
    const first = source.indexOf('function functionNativeTaskCommandContext(');
    const last = source.indexOf('\nfunction functionNativeTaskRuntime(', first);
    expect(first).toBeGreaterThan(-1);
    expect(last).toBeGreaterThan(first);
    const secret = 'qualification-context-secret';
    const prepare = runInNewContext(`${source.slice(first, last)}; functionNativeTaskCommandContext`, {
      applicationCommandPrincipalValues, applicationRelationalChangeScopes,
      requiredEnv(name: string) { expect(name).toBe('ARCHIMANCY_TASK_OPERATION_CONTEXT_SECRET'); return secret; },
    });
    const values = Object.freeze({ workspace: 'workspace-one' });
    const principalValues = { workspace: 'principal-fallback' };
    const principal = { ...testApplicationPrincipal('writer', { trustedContext: principalValues }), trustedContext: principalValues };
    const inherited = Object.freeze({ values, digest: 'retained-admission-digest' });
    const expected = applicationRelationalChangeScopes({ values, digestSecret: secret });
    const restored = prepare({ trustedContext: inherited }, principal);
    expect(restored.changeScopes).toEqual(expected);
    expect(restored.digest).toBe(inherited.digest);
    expect(restored.values.workspace).toBe('workspace-one');
    expect(inherited).not.toHaveProperty('changeScopes');
    const existing = Object.freeze({ global: 'a'.repeat(64), 'context:workspace': 'b'.repeat(64) });
    expect(prepare({ trustedContext: { ...inherited, changeScopes: existing } }, principal).changeScopes).toBe(existing);
    expect(prepare({}, principal).changeScopes).toEqual(applicationRelationalChangeScopes({ values: principal.trustedContext, digestSecret: secret }));
    expect(prepare({ trustedContext: inherited }, undefined)).toBe(inherited);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 120000);
