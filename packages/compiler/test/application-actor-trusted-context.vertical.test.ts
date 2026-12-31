import { createHash } from 'node:crypto';
import {
  actor,
  createApplicationActor,
  createApplicationActorTurnAuthority,
  createDeterministicApplicationActorRuntime,
  executeApplicationActorInvocation,
  installApplicationActorInvocationAuthorityResolver,
  installApplicationActorRuntimeResolver,
} from '@archimancy/archimancy';
import { stageApplicationManagedWorkflowStart } from '@archimancy/archimancy/actor-runtime';
import {
  type ApplicationAuthorizationReceipt,
  type ApplicationWorkloadAuthorityEnvelope,
  applicationCausalPrincipalContext,
  canonicalJsonV1String,
  canonicalJsonV1Value,
  createApplicationExecutionPrincipalV1,
  validateApplicationAdmissionContextV1,
} from '@archimancy/core';
import {
  createSignedEnvelopeCodec,
  signedEnvelopeUtf8Key,
  staticSignedEnvelopeKeyProvider,
} from '@archimancy/runtime';
import { normalizeSchema } from '@archimancy/sdk';
import { type } from 'arktype';
import { afterEach, describe, expect, it } from 'vitest';
import {
  generatedApplicationActorInvocationClientSource,
  generatedApplicationInternalActorAuthorizationSource,
} from '../src/application-actor-invocation.js';

function stableDigest(value: unknown): string {
  return createHash('sha256').update(canonicalJsonV1String(value)).digest('hex');
}

describe('internal actor trustedContext propagation (signed admission fail-closed)', () => {
  const previousSecret = process.env.ARCHIMANCY_INTERNAL_OPERATION_SECRET;
  const previousEndpoint = process.env.ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT;

  afterEach(() => {
    if (previousSecret === undefined) delete process.env.ARCHIMANCY_INTERNAL_OPERATION_SECRET;
    else process.env.ARCHIMANCY_INTERNAL_OPERATION_SECRET = previousSecret;
    if (previousEndpoint === undefined) delete process.env.ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT;
    else process.env.ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT = previousEndpoint;
  });

  it('emits signed internal actor admission codec on both client and receiver', () => {
    const clientSource = generatedApplicationActorInvocationClientSource();
    const receiverSource = generatedApplicationInternalActorAuthorizationSource();

    expect(clientSource).toContain("purpose: 'archimancy.internal-actor-admission/v1'");
    expect(clientSource).toContain('admissionEnvelope');
    expect(receiverSource).toContain("purpose: 'archimancy.internal-actor-admission/v1'");
    expect(receiverSource).toContain('Internal actor invocation requires a signed admission envelope.');
    expect(receiverSource).toContain(
      'Internal actor signed admission envelope does not match the invocation principal or trusted context digest.',
    );
    expect(receiverSource).toContain('createApplicationActorTurnAuthority({');
    expect(receiverSource).toContain('trustedContext: verifiedAdmission.trustedContext');
  });

  it('preserves trustedContext.principalScope end-to-end across internal actor invocation, actor turns, alarms, and actor-outbox workflow starts, and fails closed when missing or tampered', async () => {
    const secret = 'test-internal-operation-secret-32-bytes-minimum';
    process.env.ARCHIMANCY_INTERNAL_OPERATION_SECRET = secret;
    process.env.ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT = 'http://actor-host.internal:3000';

    const appName = 'actor-context-propagation';
    const commandOpId = 'archimancy://actors/coordinator.v1/operations/enqueue';
    const alarmOpId = 'archimancy://actors/coordinator.v1/operations/wake';
    const workloadIdentity = {
      id: `identity:${appName}:workload:processor.test`,
      kind: 'workload' as const,
      issuer: `archimancy://${appName}`,
      subject: 'processor.test',
    };
    const commandEnvelope: ApplicationWorkloadAuthorityEnvelope = {
      id: 'envelope:coordinator.v1:enqueue',
      apiVersion: 'archimancy.workloadAuthority/v1alpha1',
      catalogRevision: 'catalog-rev-1',
      workloadIdentity,
      operationId: commandOpId,
      restrictions: { predicates: [] },
      inputSchemaDigest: `sha256:${'0'.repeat(64)}`,
      transports: ['event'],
      audiences: [appName],
      delegation: 'forbidden',
      impersonation: 'forbidden',
    };
    const alarmEnvelope: ApplicationWorkloadAuthorityEnvelope = {
      id: 'envelope:coordinator.v1:wake',
      apiVersion: 'archimancy.workloadAuthority/v1alpha1',
      catalogRevision: 'catalog-rev-1',
      workloadIdentity,
      operationId: alarmOpId,
      restrictions: { predicates: [] },
      inputSchemaDigest: `sha256:${'0'.repeat(64)}`,
      transports: ['event'],
      audiences: [appName],
      delegation: 'forbidden',
      impersonation: 'forbidden',
    };

    const trustedContextValues = { principalScope: 'tenant-alpha', region: 'us-east' };
    const trustedContextDigest = `sha256:${stableDigest(trustedContextValues)}`;
    const deadline = new Date(Date.now() + 60_000).toISOString();
    const executionPrincipal = createApplicationExecutionPrincipalV1({
      application: appName,
      executionKind: 'processor',
      executionId: 'processor.test:evt-1',
      attempt: 1,
      workloadIdentity,
      envelopes: [commandEnvelope, alarmEnvelope],
      trustedContextDigest,
      audience: [appName],
      catalogRevision: 'catalog-rev-1',
      authorityRevision: 'auth-rev-1',
      deadline,
      cancellationRevision: 'active:processor.test:evt-1',
      authenticationMethod: 'archimancy-postgres-stream-delivery/v1',
    });

    const operationAuthority = {
      async authorizeExecution(request: {
        readonly principal: typeof executionPrincipal;
        readonly envelope: ApplicationWorkloadAuthorityEnvelope;
        readonly target: { readonly kind: 'target'; readonly model: string; readonly identity: { readonly key: string } };
        readonly audience: string;
        readonly transport: 'event' | 'direct' | 'workflow';
        readonly inputDigest: string;
        readonly trustedContextDigest: string;
        readonly idempotencyKey: string;
      }) {
        const receipt: ApplicationAuthorizationReceipt = {
          apiVersion: 'archimancy.authorizationReceipt/v1alpha1',
          id: `receipt:${request.idempotencyKey}`,
          application: appName,
          operationId: request.envelope.operationId,
          operationVersion: 'v1',
          catalogRevision: 'catalog-rev-1',
          authorityRevision: request.principal.authorityRevision,
          principal: request.principal,
          target: request.target,
          audience: request.audience,
          transport: request.transport,
          inputDigest: request.inputDigest,
          trustedContextDigest: request.trustedContextDigest,
          matchedPermissionIds: ['permission:coordinator'],
          matchedGrantIds: ['grant-coordinator'],
          scopeEvidence: [],
          admittedAt: new Date().toISOString(),
          expiresAt: deadline,
          workloadEnvelopeId: request.envelope.id,
          executionPrincipalId: request.principal.id,
        };
        return { allowed: true, principal: request.principal, receipt };
      },
    };

    const requiredEnv = (name: string): string => {
      const value = process.env[name];
      if (!value) throw new Error(`Missing required env ${name}`);
      return value;
    };

    // typecast: evaluates generated JS runtime module with typed test bindings.
    const receiverEvaluator = new Function(
      'deps',
      `const {
        requiredEnv,
        createSignedEnvelopeCodec,
        signedEnvelopeUtf8Key,
        staticSignedEnvelopeKeyProvider,
        canonicalJsonV1Value,
        normalizeSchema,
        createApplicationSchemaValidationFailure,
        applicationOperationInputDigest,
        actorWorkloadAuthority,
        operationAuthority,
        applicationCausalPrincipalContext,
        createApplicationActorTurnAuthority,
      } = deps;
      ${generatedApplicationInternalActorAuthorizationSource()}
      return { internalActorAdmissionCodec, authorizeInternalApplicationActor };`,
    ) as (deps: Record<string, unknown>) => {
      readonly internalActorAdmissionCodec: () => ReturnType<typeof createSignedEnvelopeCodec>;
      readonly authorizeInternalApplicationActor: (
        invocation: unknown,
        binding: unknown,
      ) => Promise<{
        readonly key: string;
        readonly input: { readonly targetId: string };
        readonly authority: ReturnType<typeof createApplicationActorTurnAuthority>;
        readonly authorizationReceiptId: string;
      }>;
    };

    const { internalActorAdmissionCodec, authorizeInternalApplicationActor } = receiverEvaluator({
      requiredEnv,
      createSignedEnvelopeCodec,
      signedEnvelopeUtf8Key,
      staticSignedEnvelopeKeyProvider,
      canonicalJsonV1Value,
      normalizeSchema,
      createApplicationSchemaValidationFailure: (message: string) => new Error(message),
      applicationOperationInputDigest: (value: unknown) => `sha256:${stableDigest(value)}`,
      actorWorkloadAuthority: new Map([
        [commandEnvelope.id, commandEnvelope],
        [alarmEnvelope.id, alarmEnvelope],
      ]),
      operationAuthority,
      applicationCausalPrincipalContext,
      createApplicationActorTurnAuthority,
    });

    const binding = createApplicationActor('coordinator.v1', {
      key: type('string'),
      state: type({ count: 'number.integer >= 0' }),
      protocol: {
        enqueue: actor.command({
          input: type({ targetId: 'string' }),
          output: type({ count: 'number.integer >= 0' }),
        }),
        wake: actor.alarm(type({ targetId: 'string' })),
      },
    });
    binding.on.initialize(() => ({ count: 0 }));
    binding.on.enqueue(async (turn, input) => {
      const current = await turn.state();
      const next = { count: current.count + 1 };
      await turn.setState(next);
      stageApplicationManagedWorkflowStart({
        kind: 'workflow',
        contract: { id: 'example.dispatch.v1', name: 'example.dispatch', version: 'v1' },
        input: { targetId: input.targetId },
        idempotencyKey: `dispatch:cmd:${input.targetId}`,
      });
      return next;
    });
    binding.on.wake(async (turn, input) => {
      const current = await turn.state();
      await turn.setState({ count: current.count + 1 });
      stageApplicationManagedWorkflowStart({
        kind: 'workflow',
        contract: { id: 'example.dispatch.v1', name: 'example.dispatch', version: 'v1' },
        input: { targetId: input.targetId },
        idempotencyKey: `dispatch:alarm:${input.targetId}`,
      });
    });

    const deliveredWorkflowRequests: Array<{ readonly idempotencyKey: string; readonly admissionToken: string }> = [];
    const scheduledWorkflowAdmission = createSignedEnvelopeCodec({
      purpose: 'archimancy.workflow-gateway-admission/v1',
      keys: staticSignedEnvelopeKeyProvider({
        current: {
          id: 'application-internal-operation',
          key: signedEnvelopeUtf8Key(secret),
        },
      }),
      validatePayload: (value) => validateApplicationAdmissionContextV1(value),
      maximumEncodedBytes: 32_768,
      maximumLifetimeMs: 60_000,
    });

    const runtime = createDeterministicApplicationActorRuntime({
      deliverWorkflowStart: async (effect) => {
        const admission = effect.authority?.admission;
        if (!admission) {
          throw new Error(`Actor outbox workflow start ${effect.contract.id} requires canonical turn admission.`);
        }
        const admissionToken = await scheduledWorkflowAdmission.sign(admission, { expiresInMs: 60_000 });
        deliveredWorkflowRequests.push({
          idempotencyKey: effect.idempotencyKey,
          admissionToken,
        });
      },
    });
    const disposeRuntime = installApplicationActorRuntimeResolver(() => runtime);
    const disposeInvocationAuthority = installApplicationActorInvocationAuthorityResolver(async (request) => {
      const sourceAdmission = request.current.admission;
      if (!sourceAdmission?.authorizationReceipt) {
        throw new Error('Actor alarm enqueue requires canonical source admission.');
      }
      return createApplicationActorTurnAuthority({
        admission: {
          principal: sourceAdmission.principal,
          trustedContext: sourceAdmission.trustedContext.values,
        },
        operationId: `archimancy://actors/${request.actor}/operations/${request.member}`,
        correlationId: sourceAdmission.correlationId,
        ...(sourceAdmission.deadline ? { deadline: sourceAdmission.deadline } : {}),
        ...(sourceAdmission.cancellation ? { cancellation: sourceAdmission.cancellation } : {}),
        causalPrincipal: request.current.causalPrincipal,
        authorizationReceipt: sourceAdmission.authorizationReceipt,
      });
    });

    try {
      // Wire the generated client (`invokeApplicationActorBinding`) directly into the generated receiver.
      const mockFetch = async (url: string, init: RequestInit): Promise<Response> => {
        expect(url).toBe('http://actor-host.internal:3000/__archimancy/v1/internal/actors/invoke');
        const headers = new Headers(init.headers);
        expect(headers.get('authorization')).toBe(`Bearer ${secret}`);
        const invocation = JSON.parse(String(init.body));
        const admitted = await authorizeInternalApplicationActor(invocation, binding);
        // typecast: actor handle protocol members are widened to the runtime dispatch contract.
        const executed = await executeApplicationActorInvocation(binding as unknown as Parameters<typeof executeApplicationActorInvocation>[0], {
          member: invocation.member,
          memberKind: invocation.memberKind,
          key: admitted.key,
          input: admitted.input,
          idempotencyKey: invocation.idempotencyKey,
          ...(invocation.scheduledAt ? { scheduledAt: invocation.scheduledAt } : {}),
          authority: admitted.authority,
        });
        return new Response(
          JSON.stringify(
            invocation.memberKind === 'command'
              ? { result: executed.result, authorizationReceiptId: admitted.authorizationReceiptId }
              : { receipt: executed.receipt, authorizationReceiptId: admitted.authorizationReceiptId },
          ),
          { status: invocation.memberKind === 'command' ? 200 : 202, headers: { 'content-type': 'application/json' } },
        );
      };

      // typecast: evaluates generated client runtime helper with typed test bindings.
      const clientEvaluator = new Function(
        'deps',
        `const {
          requiredEnv,
          createSignedEnvelopeCodec,
          signedEnvelopeUtf8Key,
          staticSignedEnvelopeKeyProvider,
          canonicalJsonV1Value,
          fetch,
        } = deps;
        ${generatedApplicationActorInvocationClientSource()}
        return { invokeApplicationActorBinding };`,
      ) as (deps: Record<string, unknown>) => {
        readonly invokeApplicationActorBinding: (
          binding: { readonly actor: string; readonly member: string; readonly memberKind: 'command' | 'message' | 'alarm' },
          key: string,
          input: unknown,
          options: unknown,
          authority: unknown,
        ) => Promise<unknown>;
      };

      const { invokeApplicationActorBinding } = clientEvaluator({
        requiredEnv,
        createSignedEnvelopeCodec,
        signedEnvelopeUtf8Key,
        staticSignedEnvelopeKeyProvider,
        canonicalJsonV1Value,
        fetch: mockFetch,
      });

      // 1. Happy path (command): generated client signs admissionEnvelope -> receiver verifies & preserves trustedContext -> actor outbox workflow start carries principalScope!
      const commandResult = await invokeApplicationActorBinding(
        { actor: 'coordinator.v1', member: 'enqueue', memberKind: 'command' },
        'queue-1',
        { targetId: 'target-42' },
        {},
        {
          idempotencyKey: 'idem-cmd-1',
          trustedContext: trustedContextValues,
          correlationId: 'corr-evt-1',
          causationId: 'evt-1',
          envelope: {
            principal: executionPrincipal,
            causalPrincipal: { id: executionPrincipal.id },
            trustedContextDigest,
            transport: 'event',
            audience: appName,
            workloadAuthorityId: commandEnvelope.id,
          },
        },
      );
      expect(commandResult).toEqual({ count: 1 });
      expect(deliveredWorkflowRequests).toHaveLength(1);
      const commandWorkflowRequest = deliveredWorkflowRequests[0];
      if (!commandWorkflowRequest) throw new Error('Expected command workflow start request.');
      const verifiedCommandWorkflowAdmission = (
        await scheduledWorkflowAdmission.verify(commandWorkflowRequest.admissionToken)
      ).payload;
      expect(verifiedCommandWorkflowAdmission.trustedContext.values).toEqual(trustedContextValues);
      expect(verifiedCommandWorkflowAdmission.trustedContext.digest).toBe(trustedContextDigest);
      expect(verifiedCommandWorkflowAdmission.operation.transport).toBe('actor');

      // 2. Happy path (alarm): scheduled via internal invoke, persisted with canonical admission, delivered to alarm handler -> actor outbox workflow start preserves principalScope!
      const alarmAt = new Date(Date.now() + 5_000).toISOString();
      await invokeApplicationActorBinding(
        { actor: 'coordinator.v1', member: 'wake', memberKind: 'alarm' },
        'queue-1',
        { targetId: 'target-alarm-7' },
        { scheduledAt: alarmAt },
        {
          idempotencyKey: 'idem-alarm-1',
          trustedContext: trustedContextValues,
          correlationId: 'corr-alarm-1',
          causationId: 'evt-alarm-1',
          envelope: {
            principal: executionPrincipal,
            causalPrincipal: { id: executionPrincipal.id },
            trustedContextDigest,
            transport: 'event',
            audience: appName,
            workloadAuthorityId: alarmEnvelope.id,
          },
        },
      );
      const persistedAlarms = runtime.snapshot().alarms;
      expect(persistedAlarms).toHaveLength(1);
      const persistedAlarm = persistedAlarms[0];
      if (!persistedAlarm) throw new Error('Expected persisted actor alarm.');
      expect(persistedAlarm.authority?.admission?.trustedContext.values).toEqual(trustedContextValues);
      await runtime.tick(new Date(Date.parse(alarmAt) + 1_000));
      expect(deliveredWorkflowRequests).toHaveLength(2);
      const alarmWorkflowRequest = deliveredWorkflowRequests[1];
      if (!alarmWorkflowRequest) throw new Error('Expected alarm workflow start request.');
      const verifiedAlarmWorkflowAdmission = (
        await scheduledWorkflowAdmission.verify(alarmWorkflowRequest.admissionToken)
      ).payload;
      expect(verifiedAlarmWorkflowAdmission.trustedContext.values).toEqual(trustedContextValues);
      expect(verifiedAlarmWorkflowAdmission.trustedContext.digest).toBe(trustedContextDigest);

      // 3. Fail-closed: missing admissionEnvelope even if unsigned trustedContext is smuggled.
      await expect(
        authorizeInternalApplicationActor(
          {
            actor: 'coordinator.v1',
            member: 'enqueue',
            memberKind: 'command',
            key: 'queue-1',
            input: { targetId: 'target-42' },
            idempotencyKey: 'idem-missing',
            authority: {
              principal: executionPrincipal,
              causalPrincipal: { id: executionPrincipal.id },
              trustedContextDigest,
              trustedContext: { principalScope: 'spoofed-tenant' },
              transport: 'event',
              audience: appName,
              workloadAuthorityId: commandEnvelope.id,
            },
          },
          binding,
        ),
      ).rejects.toThrow('Internal actor invocation requires a signed admission envelope.');

      // 4. Fail-closed: tampered signature on admissionEnvelope.
      const validEnvelope = await internalActorAdmissionCodec().sign(
        {
          principalId: executionPrincipal.id,
          trustedContextDigest,
          trustedContext: trustedContextValues,
          correlationId: 'corr-evt-2',
        },
        { expiresInMs: 60_000 },
      );
      await expect(
        authorizeInternalApplicationActor(
          {
            actor: 'coordinator.v1',
            member: 'enqueue',
            memberKind: 'command',
            key: 'queue-1',
            input: { targetId: 'target-42' },
            idempotencyKey: 'idem-tampered',
            authority: {
              principal: executionPrincipal,
              causalPrincipal: { id: executionPrincipal.id },
              trustedContextDigest,
              admissionEnvelope: `${validEnvelope.slice(0, -2)}${validEnvelope.at(-2) === 'A' ? 'B' : 'A'}${validEnvelope.slice(-1)}`,
              transport: 'event',
              audience: appName,
              workloadAuthorityId: commandEnvelope.id,
            },
          },
          binding,
        ),
      ).rejects.toThrow();

      // 5. Fail-closed: envelope signed with a different secret.
      const wrongSecretCodec = createSignedEnvelopeCodec({
        purpose: 'archimancy.internal-actor-admission/v1',
        keys: staticSignedEnvelopeKeyProvider({
          current: {
            id: 'application-internal-operation',
            key: signedEnvelopeUtf8Key('wrong-secret-32-bytes-minimum-value'),
          },
        }),
        // typecast: adversarial wrong-secret test codec forwards arbitrary test payload objects verbatim.
        validatePayload: (value) => value as Record<string, unknown>,
        maximumEncodedBytes: 32_768,
        maximumLifetimeMs: 60_000,
      });
      const wrongSecretEnvelope = await wrongSecretCodec.sign(
        {
          principalId: executionPrincipal.id,
          trustedContextDigest,
          trustedContext: { principalScope: 'forged-tenant' },
          correlationId: 'corr-forged',
        },
        { expiresInMs: 60_000 },
      );
      await expect(
        authorizeInternalApplicationActor(
          {
            actor: 'coordinator.v1',
            member: 'enqueue',
            memberKind: 'command',
            key: 'queue-1',
            input: { targetId: 'target-42' },
            idempotencyKey: 'idem-wrong-secret',
            authority: {
              principal: executionPrincipal,
              causalPrincipal: { id: executionPrincipal.id },
              trustedContextDigest,
              admissionEnvelope: wrongSecretEnvelope,
              transport: 'event',
              audience: appName,
              workloadAuthorityId: commandEnvelope.id,
            },
          },
          binding,
        ),
      ).rejects.toThrow();

      // 6. Fail-closed: validly signed envelope whose principalId or trustedContextDigest disagrees with the invocation.
      const mismatchedDigestEnvelope = await internalActorAdmissionCodec().sign(
        {
          principalId: executionPrincipal.id,
          trustedContextDigest: `sha256:${stableDigest({ principalScope: 'other-tenant' })}`,
          trustedContext: { principalScope: 'other-tenant' },
          correlationId: 'corr-mismatch',
        },
        { expiresInMs: 60_000 },
      );
      await expect(
        authorizeInternalApplicationActor(
          {
            actor: 'coordinator.v1',
            member: 'enqueue',
            memberKind: 'command',
            key: 'queue-1',
            input: { targetId: 'target-42' },
            idempotencyKey: 'idem-mismatch',
            authority: {
              principal: executionPrincipal,
              causalPrincipal: { id: executionPrincipal.id },
              trustedContextDigest,
              admissionEnvelope: mismatchedDigestEnvelope,
              transport: 'event',
              audience: appName,
              workloadAuthorityId: commandEnvelope.id,
            },
          },
          binding,
        ),
      ).rejects.toThrow(
        'Internal actor signed admission envelope does not match the invocation principal or trusted context digest.',
      );
    } finally {
      disposeInvocationAuthority();
      disposeRuntime();
    }
  });
});
