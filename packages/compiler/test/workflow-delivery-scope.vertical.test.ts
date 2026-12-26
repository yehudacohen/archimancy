import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { createHash } from 'node:crypto';
import { app, applicationGraphFor, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import * as core from '@archimancy/core';
import { nodeConstantTimeTextEqual, nodeKeyedDigestHex } from '@archimancy/runtime/node-integrity';
import { decodeHatchetWorkflowTransportInput, encodeHatchetWorkflowTransportInput } from '@archimancy/runtime-hatchet';
import { describe, expect, it } from 'vitest';
import { applicationAdmittedContextDigest } from '../../archimancy/src/relational-runtime.js';
import { canonicalApplicationTaskServicePrincipal } from '../../archimancy/src/task-operation-runtime.js';
import { createApplicationTaskQueryRuntime, verifyApplicationTaskQueryAdmission } from '../../archimancy/src/task-query-runtime.js';
import { applicationWorkflowCausalPrincipalMetadata, applicationWorkflowDeliveryProofMetadata, authenticateApplicationWorkflowInvocation } from '../../archimancy/src/workflow-runtime.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

const workerSecret = 'workflow-worker-integrity-test-secret-32-bytes';
const httpSecret = 'workflow-http-context-test-secret-32-bytes';
function generatedRuntime() {
  const application = app('scope-proof');
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'scope-proof' }));
  application.workflow('scope.parent.v1', { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) }, async () => ({ ok: true }));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected graph.');
  const worker = graph.nodes.find(node => node.kind === 'workflowWorker');
  if (worker?.kind !== 'workflowWorker') throw new Error('Expected worker.');
  const source = generatedWorkerSource(workflowContract(graph, worker), 'local', createApplicationRequiredNativeEnvironment());
  const oneFunction = (name: string) => {
    const start = source.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`Missing ${name}.`);
    return source.slice(start, source.indexOf('\n}\n', start) + 3);
  };
  const first = source.indexOf('const verifiedWorkflowMetadata =');
  const last = source.indexOf('function workflowTelemetryBoundary(', first);
  const admissionStart = source.indexOf('async function canonicalManagedAdmissionUnchecked(');
  const admissionEnd = source.indexOf('\n}\n', admissionStart) + 3;
  const NonRetryableError = class extends Error {};
  const bindings = {
    ...core, createHash, nodeKeyedDigestHex, nodeConstantTimeTextEqual,
    decodeHatchetWorkflowTransportInput, encodeHatchetWorkflowTransportInput,
    applicationWorkflowCausalPrincipalMetadata, applicationWorkflowDeliveryProofMetadata,
    canonicalApplicationTaskServicePrincipal, operationAuthority: undefined,
    NonRetryableError,
    requiredEnv: () => workerSecret,
  };
  return new Function(...Object.keys(bindings), `${source.slice(first, last)}
    ${source.slice(admissionStart, admissionEnd)}
    ${oneFunction('childInvocationMetadata')}
    return { authenticatedWorkflowMetadata, workflowDelivery, metadata, childInvocationMetadata, canonicalManagedAdmissionUnchecked };
  `)(...Object.values(bindings));
}
function dispatch(runtime: ReturnType<typeof generatedRuntime>) {
  const input = { id: 'record-one' };
  const values = { ownerId: 'owner-one' };
  const metadata = {
    idempotencyKey: 'original-dispatch',
    trustedContext: { values, digest: applicationAdmittedContextDigest({ values, digestSecret: httpSecret }) },
    causalPrincipal: { id: 'owner-one', identity: { id: 'identity:scope-proof:human:owner-one', kind: 'human', issuer: 'test', subject: 'owner-one' }, grantIds: [] },
  };
  const carrier = encodeHatchetWorkflowTransportInput(input, runtime.authenticatedWorkflowMetadata('scope.child.v1', input, metadata));
  return { input, metadata, carrier };
}

describe('verified workflow delivery scope', () => {
  it('accepts the shared managed-dispatch signer used by event processors', () => {
    const runtime = generatedRuntime();
    const input = { id: 'record-one' };
    const values = { ownerId: 'owner-one' };
    const signed = authenticateApplicationWorkflowInvocation({
      application: 'scope-proof',
      contract: 'scope.child.v1',
      input,
      secret: workerSecret,
      metadata: {
        idempotencyKey: 'processor:event-one:scope.child.v1:route-one',
        trustedContext: {
          values,
          digest: applicationAdmittedContextDigest({ values, digestSecret: httpSecret }),
        },
        [applicationWorkflowCausalPrincipalMetadata]: {
          id: 'publisher-one',
          identity: { id: 'identity:scope-proof:human:publisher-one', kind: 'human', issuer: 'test', subject: 'publisher-one' },
          grantIds: [],
        },
      },
    });
    const carrier = encodeHatchetWorkflowTransportInput(input, signed);
    const delivery = runtime.workflowDelivery(carrier, { stepRunId: () => 'retained-step' }, 'scope.child.v1');

    expect(runtime.metadata({}, 'task', delivery.metadata).trustedContext).toEqual(signed.trustedContext);
  });

  it('preserves exact scope through retries and rejects tampered input, owner, digest, contract, intent or missing proof', () => {
    const runtime = generatedRuntime();
    const { carrier, metadata } = dispatch(runtime);
    const context = { stepRunId: () => 'retained-step', retryCount: () => 2 };
    const delivery = runtime.workflowDelivery(carrier, context, 'scope.child.v1');
    const admitted = runtime.metadata(context, 'task', delivery.metadata);
    expect(admitted.trustedContext).toEqual(metadata.trustedContext);
    expect(admitted.attempt).toBe(3);
    expect(Object.isFrozen(admitted.trustedContext.values)).toBe(true);
    expect(() => { admitted.trustedContext.values.ownerId = 'other'; }).toThrow();
    expect(() => runtime.workflowDelivery(carrier, context, 'other-contract')).toThrow('integrity-invalid');
    for (const field of ['archimancy.trusted-context', 'archimancy.causal-principal', 'archimancy.idempotency-key', 'archimancy.delivery-proof']) {
      const changed = { ...carrier, __archimancyWorkflow: { ...carrier.__archimancyWorkflow,
        metadata: { ...carrier.__archimancyWorkflow.metadata, [field]: 'tampered' } } };
      expect(() => runtime.workflowDelivery(changed, context, 'scope.child.v1')).toThrow('integrity-invalid');
    }
    const changedInput = structuredClone(carrier);
    changedInput.input.id = 'record-two';
    expect(() => runtime.workflowDelivery(changedInput, context, 'scope.child.v1')).toThrow('integrity-invalid');
    const { ['archimancy.delivery-proof']: _proof, ...unbound } = carrier.__archimancyWorkflow.metadata;
    const missingProof = { ...carrier, __archimancyWorkflow: { ...carrier.__archimancyWorkflow, metadata: unbound } };
    expect(() => runtime.workflowDelivery(missingProof, context, 'scope.child.v1')).toThrow('integrity-invalid');
    expect(() => runtime.metadata(context, 'task', { ...delivery.metadata })).toThrow('integrity-required');
  });

  it('does not inherit a provider parent key into a signed unkeyed child', () => {
    const runtime = generatedRuntime();
    const { input, metadata } = dispatch(runtime);
    const { idempotencyKey: _key, ...unkeyed } = metadata;
    const carrier = encodeHatchetWorkflowTransportInput(input, runtime.authenticatedWorkflowMetadata('scope.child.v1', input, unkeyed));
    const delivery = runtime.workflowDelivery(carrier, { additionalMetadata: () => ({
      'archimancy.idempotency-key': 'provider-parent-key', 'archimancy.trusted-context': 'wrong-inherited-scope',
    }) }, 'scope.child.v1');
    expect(delivery.metadata['archimancy.idempotency-key']).toBeUndefined();
    expect(runtime.metadata({}, 'task', delivery.metadata).trustedContext).toEqual(metadata.trustedContext);
  });

  it('does not let a child replace the inherited owner context or causal identity', () => {
    const runtime = generatedRuntime();
    const { metadata } = dispatch(runtime);
    expect(runtime.childInvocationMetadata(metadata, { idempotencyKey: 'child-one' }).trustedContext).toEqual(metadata.trustedContext);
    expect(() => runtime.childInvocationMetadata(metadata, { trustedContext: { values: { ownerId: 'other' }, digest: 'forged' } })).toThrow('authority-override');
    expect(() => runtime.childInvocationMetadata(metadata, { causalPrincipal: { id: 'other' } })).toThrow('authority-override');
  });

  it('keeps legacy plain deliveries unscoped and rejects unsigned provider authority', () => {
    const runtime = generatedRuntime();
    const input = { id: 'legacy-record', ownerId: 'payload-is-not-authority' };
    const delivery = runtime.workflowDelivery(input, {}, 'scope.child.v1');
    expect(runtime.metadata({}, 'task', delivery.metadata).trustedContext).toBeUndefined();
    const { metadata } = dispatch(runtime);
    for (const additionalMetadata of [
      { 'archimancy.trusted-context': JSON.stringify(metadata.trustedContext) },
      { 'archimancy.causal-principal': JSON.stringify(metadata.causalPrincipal) },
    ]) {
      expect(() => runtime.workflowDelivery(input, { additionalMetadata: () => additionalMetadata }, 'scope.child.v1'))
        .toThrow('integrity-invalid');
    }
  });

  it('admits the declared service with verified owner scope and signs that scope for the query audience without human roles', async () => {
    const runtime = generatedRuntime();
    const { carrier, metadata } = dispatch(runtime);
    const context = { stepRunId: () => 'retained-step' };
    const delivery = runtime.workflowDelivery(carrier, context, 'scope.child.v1');
    const admitted = await runtime.canonicalManagedAdmissionUnchecked({
      context, executionKind: 'task', handlerId: 'child-handler', operationId: 'archimancy://tasks/scope.child.v1/operations/execute',
      envelopes: [], timeoutSeconds: 30, principal: { id: 'reader', authorizationVersion: 'v1' }, transportedMetadata: delivery.metadata,
    });
    expect(admitted.servicePrincipal.trustedContext).toEqual({ ownerId: 'owner-one' });
    expect(admitted.servicePrincipal.identity.kind).toBe('service');
    expect(admitted.servicePrincipal.roles).toBeUndefined();
    expect(admitted.servicePrincipal.trustedContextDigest).not.toBe(metadata.trustedContext.digest);
    let seen: Awaited<ReturnType<typeof verifyApplicationTaskQueryAdmission>> | undefined;
    const queries = createApplicationTaskQueryRuntime({ cursorSecret: workerSecret,
      queries: [{ id: 'Record.byId', model: 'Neutral', name: 'read', version: 'v1', audience: 'gateway.records', endpoint: 'http://gateway/record/snapshot',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
        outputSchema: { type: 'object' }, timeoutMs: 1000, maxResultBytes: 1000 }],
      fetch: Object.assign(async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        seen = await verifyApplicationTaskQueryAdmission({ request: new Request('http://gateway/record/snapshot', init), cursorSecret: workerSecret,
          audience: 'gateway.records', query: 'Record.byId', input: { id: 'record-one' } });
        return new Response(JSON.stringify({ kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: 'Record.byId', value: { id: 'record-one' } }));
      }, { preconnect() {} }),
    }).bind({ read: 'Record.byId' }, admitted.servicePrincipal);
    const read = queries.read;
    if (!read) throw new Error('Expected bound query.');
    await read({ id: 'record-one' });
    expect(seen?.trustedContext).toEqual({ ownerId: 'owner-one' });
    expect(seen?.principal.identity).toEqual(admitted.servicePrincipal.identity);
    expect(seen?.principal.roles ?? []).not.toContain('publisher');
  });

  it('verifies Rivet scheduled delivery proofs across PostgreSQL jsonb key reordering for both canonical and legacy pre-upgrade proofs', () => {
    const application = app('scope-proof');
    application.provide(WorkflowEngine, WorkflowEngine.rivet({ namespace: 'scope-proof', pool: 'workflows' }));
    application.workflow('scope.scheduled.v1', { input: type({ id: 'string', slot: 'number' }), output: type({ ok: 'boolean' }) }, async () => ({ ok: true }));
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected Rivet graph.');
    const worker = graph.nodes.find(node => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected Rivet workflow worker.');
    const source = generatedWorkerSource(workflowContract(graph, worker), 'local', createApplicationRequiredNativeEnvironment());
    const first = source.indexOf('const verifiedWorkflowMetadata =');
    const last = source.indexOf('function workflowTelemetryBoundary(', first);
    const NonRetryableError = class extends Error {};
    const bindings = {
      ...core, createHash, nodeKeyedDigestHex, nodeConstantTimeTextEqual,
      applicationWorkflowCausalPrincipalMetadata, applicationWorkflowDeliveryProofMetadata,
      NonRetryableError,
      requiredEnv: () => workerSecret,
    };
    // typecast: compiled runtime probe harness.
    const rivetRuntime = new Function(...Object.keys(bindings), `${source.slice(first, last)}
      return { workflowDelivery };
    `)(...Object.values(bindings)) as {
      workflowDelivery(input: object, context: { metadata: Record<string, unknown> }, contractName: string): { input: object; metadata: Record<string, string> };
    };

    const input = { id: 'record-one', slot: 7 };
    const values = { ownerId: 'owner-one', principalScope: 'scope-a' };
    const digest = applicationAdmittedContextDigest({ values, digestSecret: httpSecret });
    const causalPrincipal = {
      id: 'publisher-one',
      identity: { id: 'identity:scope-proof:human:publisher-one', kind: 'human' as const, issuer: 'test', subject: 'publisher-one' },
      grantIds: ['grant-1'],
    };

    // 1. Canonical proof signed by authenticateApplicationWorkflowInvocation survives Postgres jsonb key reordering.
    const signed = authenticateApplicationWorkflowInvocation({
      application: 'scope-proof',
      contract: 'scope.scheduled.v1',
      input,
      secret: workerSecret,
      metadata: {
        idempotencyKey: 'sched-evt-1:scope.scheduled.v1',
        trustedContext: { values, digest },
        [applicationWorkflowCausalPrincipalMetadata]: causalPrincipal,
      },
    });
    const jsonbReorderedInput = { slot: 7, id: 'record-one' };
    const jsonbReorderedMetadata = {
      idempotencyKey: 'sched-evt-1:scope.scheduled.v1',
      // Mimic PostgreSQL jsonb key ordering: digest before values, grantIds before identity, reversed identity keys.
      trustedContext: { digest, values: { principalScope: 'scope-a', ownerId: 'owner-one' } },
      causalPrincipal: {
        id: 'publisher-one',
        grantIds: ['grant-1'],
        identity: { subject: 'publisher-one', issuer: 'test', kind: 'human', id: 'identity:scope-proof:human:publisher-one' },
      },
      deliveryProof: signed[applicationWorkflowDeliveryProofMetadata],
    };
    expect(() => rivetRuntime.workflowDelivery(jsonbReorderedInput, { metadata: jsonbReorderedMetadata }, 'scope.scheduled.v1')).not.toThrow();

    // 2. Legacy pre-upgrade proof (signed with JS insertion order JSON.stringify) ALSO verifies after Postgres jsonb key reordering.
    const legacyProof = nodeKeyedDigestHex({
      key: workerSecret,
      purpose: 'archimancy.workflow-delivery-context/v1',
      value: core.canonicalJsonV1String({
        application: 'scope-proof',
        contract: 'scope.scheduled.v1',
        inputDigest: createHash('sha256').update(core.canonicalJsonV1String(input)).digest('hex'),
        idempotencyKey: 'sched-evt-1:scope.scheduled.v1',
        trustedContext: JSON.stringify({ values, digest }),
        causalPrincipal: JSON.stringify(causalPrincipal),
      }),
    });
    expect(() => rivetRuntime.workflowDelivery(
      jsonbReorderedInput,
      { metadata: { ...jsonbReorderedMetadata, deliveryProof: legacyProof } },
      'scope.scheduled.v1',
    )).not.toThrow();

    // 2b. Pre-upgrade Rivet schedule / rolling-upgrade child proof with nested non-alphabetical JS-insertion-order
    // objects inside trustedContext.values and changeScopes verifies cleanly via rawProof without canonical clobbering.
    const nestedTrustedContext = {
      values: {
        oauth: {
          subject: 'workload-1',
          scopes: ['read', 'write'],
          audience: ['https://api.example.test'],
          clientId: 'client-1',
          issuer: 'https://issuer.example.test',
          tokenType: 'Bearer',
        },
        issuer: 'https://issuer.example.test',
        principalScope: 'scope-a',
      },
      digest: applicationAdmittedContextDigest({
        values: {
          oauth: {
            subject: 'workload-1',
            scopes: ['read', 'write'],
            audience: ['https://api.example.test'],
            clientId: 'client-1',
            issuer: 'https://issuer.example.test',
            tokenType: 'Bearer',
          },
          issuer: 'https://issuer.example.test',
          principalScope: 'scope-a',
        },
        digestSecret: httpSecret,
      }),
      changeScopes: {
        global: 'g'.repeat(64),
        'context:oauth': 'o'.repeat(64),
        'context:issuer': 'i'.repeat(64),
        'context:principalScope': 'p'.repeat(64),
      },
    };
    const legacyNestedProof = nodeKeyedDigestHex({
      key: workerSecret,
      purpose: 'archimancy.workflow-delivery-context/v1',
      value: core.canonicalJsonV1String({
        application: 'scope-proof',
        contract: 'scope.scheduled.v1',
        inputDigest: createHash('sha256').update(core.canonicalJsonV1String(input)).digest('hex'),
        idempotencyKey: 'sched-evt-nested:scope.scheduled.v1',
        trustedContext: JSON.stringify(nestedTrustedContext),
        causalPrincipal: JSON.stringify(causalPrincipal),
      }),
    });
    expect(() => rivetRuntime.workflowDelivery(
      input,
      {
        metadata: {
          idempotencyKey: 'sched-evt-nested:scope.scheduled.v1',
          trustedContext: nestedTrustedContext,
          causalPrincipal,
          deliveryProof: legacyNestedProof,
        },
      },
      'scope.scheduled.v1',
    )).not.toThrow();

    // 2c. Pre-upgrade OAuth-admitted schedule rehydrated through PostgreSQL jsonb
    // (which reorders top-level keys to digest/values/changeScopes and nested oauth
    // keys by key-length to issuer/scopes/subject/audience/clientId/tokenType) still
    // verifies cleanly before the schedule is re-reconciled with canonical proofs.
    const jsonbReorderedNestedTrustedContext = {
      digest: nestedTrustedContext.digest,
      values: {
        oauth: {
          issuer: nestedTrustedContext.values.oauth.issuer,
          scopes: nestedTrustedContext.values.oauth.scopes,
          subject: nestedTrustedContext.values.oauth.subject,
          audience: nestedTrustedContext.values.oauth.audience,
          clientId: nestedTrustedContext.values.oauth.clientId,
          tokenType: nestedTrustedContext.values.oauth.tokenType,
        },
        issuer: nestedTrustedContext.values.issuer,
        principalScope: nestedTrustedContext.values.principalScope,
      },
      changeScopes: {
        global: nestedTrustedContext.changeScopes.global,
        'context:oauth': nestedTrustedContext.changeScopes['context:oauth'],
        'context:issuer': nestedTrustedContext.changeScopes['context:issuer'],
        'context:principalScope': nestedTrustedContext.changeScopes['context:principalScope'],
      },
    };
    const jsonbReorderedCausalPrincipal = {
      id: causalPrincipal.id,
      grantIds: causalPrincipal.grantIds,
      identity: {
        id: causalPrincipal.identity.id,
        kind: causalPrincipal.identity.kind,
        issuer: causalPrincipal.identity.issuer,
        subject: causalPrincipal.identity.subject,
      },
    };
    expect(() => rivetRuntime.workflowDelivery(
      jsonbReorderedInput,
      {
        metadata: {
          idempotencyKey: 'sched-evt-nested:scope.scheduled.v1',
          trustedContext: jsonbReorderedNestedTrustedContext,
          causalPrincipal: jsonbReorderedCausalPrincipal,
          deliveryProof: legacyNestedProof,
        },
      },
      'scope.scheduled.v1',
    )).not.toThrow();

    // 3. Any semantic tampering still fails closed immediately as non-retryable with safe diagnostic context.
    let tamperedError: unknown;
    try {
      rivetRuntime.workflowDelivery(
        jsonbReorderedInput,
        {
          metadata: {
            ...jsonbReorderedMetadata,
            trustedContext: { digest, values: { principalScope: 'scope-evil', ownerId: 'owner-one' } },
          },
        },
        'scope.scheduled.v1',
      );
    } catch (cause) {
      tamperedError = cause;
    }
    expect(tamperedError).toBeInstanceOf(NonRetryableError);
    const message = tamperedError instanceof Error ? tamperedError.message : String(tamperedError);
    expect(message).toMatch(
      /^archimancy-workflow-delivery-integrity-invalid: contract=scope\.scheduled\.v1 hasProof=true hasIdempotencyKey=true hasTrustedContext=true hasCausalPrincipal=true inputDigest=[a-f0-9]{12}$/u,
    );
    expect(message).not.toContain(workerSecret);
    expect(message).not.toContain(String(signed[applicationWorkflowDeliveryProofMetadata]));
    expect(message).not.toContain('owner-one');
    expect(message).not.toContain('scope-evil');
    expect(message).not.toContain('record-one');
  });
});
