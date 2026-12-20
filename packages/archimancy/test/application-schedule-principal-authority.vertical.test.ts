// typecast-file-boundary: Test fixtures build canonical admissions by hand and read persisted schedule snapshots.
import {
  type ApplicationScheduleAuthorityRevalidator,
  type ApplicationScheduleContext,
  createDeterministicApplicationScheduleRuntime,
  installApplicationScheduleRuntimeResolver,
  registerFixedApplicationSchedule,
  schedule,
  type,
} from '@archimancy/archimancy';
import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';
import {
  type ApplicationAdmissionInvocationContextV1,
  applicationAdmissionInvocationView,
  createApplicationAdmissionContextV1,
  validateApplicationAdmissionContextV1WithoutReceipt,
  withApplicationAdmissionExecutionV1,
} from '@archimancy/core';
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, describe, expect, it } from 'vitest';

const disposers: Array<() => void> = [];
afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
});

const admittedAt = '2026-01-01T00:00:00.000Z';
const deadline = '2026-01-02T00:00:00.000Z';

function identity(kind: 'human' | 'service' | 'workload', subject: string) {
  return Object.freeze({ id: `identity:test:${kind}:${subject}`, kind, issuer: 'archimancy://test', subject });
}

function requestAdmission(user: string, workspaceId: string, role: string): ApplicationAdmissionInvocationContextV1 {
  const principal = Object.freeze({
    id: `principal:test:human:${user}`,
    identity: identity('human', user),
    kind: 'human' as const,
    authenticationMethod: 'test-session',
    audience: Object.freeze(['schedule-principal-test']),
    roles: Object.freeze(['authenticated', role]),
    trustedContextDigest: `sha256:${user}-${workspaceId}`,
    catalogRevision: 'catalog:test',
    authorityRevision: 'authority:test',
    admittedAt,
    expiresAt: deadline,
  });
  return applicationAdmissionInvocationView(validateApplicationAdmissionContextV1WithoutReceipt(
    createApplicationAdmissionContextV1({
      admission: { principal, trustedContext: { workspaceId, workspaceRole: role, principalScope: workspaceId } },
      operation: { id: 'archimancy://routes/portfolio/operations/enable', transport: 'http' },
      correlationId: `request-${user}`,
    }),
    { now: Date.parse(admittedAt) },
  ));
}

function executionAdmission(causalUser: string, workspaceId: string): ApplicationAdmissionInvocationContextV1 {
  const workload = identity('workload', 'command-processor');
  const principal = Object.freeze({
    id: 'principal:test:execution:processor:hook:1',
    identity: workload,
    kind: 'execution' as const,
    executionKind: 'processor' as const,
    executionId: 'hook',
    attempt: 1,
    workloadIdentity: workload,
    causalPrincipalId: `principal:test:human:${causalUser}`,
    causalPrincipal: identity('human', causalUser),
    causalGrantIds: Object.freeze([] as string[]),
    authenticationMethod: 'workload-identity',
    audience: Object.freeze(['schedule-principal-test']),
    trustedContextDigest: `sha256:${causalUser}-${workspaceId}`,
    catalogRevision: 'catalog:test',
    authorityRevision: 'authority:test',
    admittedAt,
    deadline,
    expiresAt: deadline,
    cancellationRevision: 'active:hook',
    bindings: Object.freeze([]),
    effectiveAuthority: Object.freeze([]),
  });
  return applicationAdmissionInvocationView(validateApplicationAdmissionContextV1WithoutReceipt(
    withApplicationAdmissionExecutionV1(createApplicationAdmissionContextV1({
      admission: { principal, trustedContext: { workspaceId, workspaceRole: 'workspace-owner' } },
      operation: { id: 'archimancy://commands/workspace/operations/create', transport: 'framework' },
      correlationId: 'hook-run-1',
    }), { deadline, cancellation: { revision: 'active:hook' } }),
    { now: Date.parse(admittedAt) },
  ));
}

function serviceAdmission(): ApplicationAdmissionInvocationContextV1 {
  const principal = Object.freeze({
    id: 'principal:test:service:operator',
    identity: identity('service', 'operator'),
    kind: 'service' as const,
    authenticationMethod: 'test-service',
    audience: Object.freeze(['schedule-principal-test']),
    trustedContextDigest: 'sha256:service',
    catalogRevision: 'catalog:test',
    authorityRevision: 'authority:test',
    admittedAt,
    expiresAt: deadline,
  });
  return applicationAdmissionInvocationView(validateApplicationAdmissionContextV1WithoutReceipt(
    createApplicationAdmissionContextV1({
      admission: { principal, trustedContext: {} },
      operation: { id: 'archimancy://routes/operator/operations/run', transport: 'http' },
      correlationId: 'operator-1',
    }),
    { now: Date.parse(admittedAt) },
  ));
}

/** Membership table the revalidator reads: principal -> workspace -> role. */
function memberships(entries: Record<string, Record<string, string>>) {
  const calls: Array<{ principal: string; ambient: string | undefined }> = [];
  const revalidate: ApplicationScheduleAuthorityRevalidator = (recorded) => {
    calls.push({ principal: recorded.principal.id, ambient: ambient.getStore()?.principal.id });
    const workspaceId = String(recorded.trustedContext.workspaceId);
    const role = entries[recorded.principal.id]?.[workspaceId];
    if (!role) return { state: 'revoked', reason: `not a member of ${workspaceId}` };
    if (role !== recorded.trustedContext.workspaceRole) return { state: 'revoked', reason: `role is now ${role}` };
    return { state: 'current', roles: ['authenticated', role] };
  };
  return { entries, calls, revalidate };
}

const ambient = new AsyncLocalStorage<ApplicationAdmissionInvocationContextV1>();
const runner = Object.freeze({
  run<TResult>(admission: ApplicationAdmissionInvocationContextV1, invoke: () => Promise<TResult>) {
    return ambient.run(admission, invoke);
  },
});

function harness() {
  const clock = { now: new Date(admittedAt) };
  const persisted: unknown[] = [];
  const runtime = createDeterministicApplicationScheduleRuntime({
    applicationId: 'schedule-principal-test',
    environmentId: 'test',
    now: () => clock.now,
    admissionRunner: runner,
    persist: (snapshot) => { persisted.push(snapshot); },
  });
  disposers.push(installApplicationScheduleRuntimeResolver(() => runtime));
  let caller: ApplicationAdmissionInvocationContextV1 | undefined;
  disposers.push(installApplicationInvocationAdmissionResolver(() => ambient.getStore() ?? caller));
  return {
    runtime,
    clock,
    persisted,
    as(admission: ApplicationAdmissionInvocationContextV1) { caller = admission; },
    async advance(ms: number) {
      clock.now = new Date(clock.now.getTime() + ms);
      return runtime.tick(clock.now);
    },
  };
}

interface Observed {
  readonly principalId: string;
  readonly kind: string;
  readonly roles: readonly string[] | undefined;
  readonly workspaceId: unknown;
  readonly ambientPrincipalId: string | undefined;
  readonly transport: string;
  readonly authenticationMethod: string;
  readonly audience: readonly string[];
  readonly authority: ApplicationScheduleContext['authority'];
}

function observingHandler(observed: Observed[]) {
  return async (_input: object, context: ApplicationScheduleContext) => {
    observed.push({
      principalId: context.admission.principal.id,
      kind: context.admission.principal.kind,
      roles: context.admission.principal.roles,
      workspaceId: context.admission.trustedContext.values.workspaceId,
      ambientPrincipalId: ambient.getStore()?.principal.id,
      transport: context.admission.operation.transport,
      authenticationMethod: context.admission.principal.authenticationMethod,
      audience: context.admission.principal.audience,
      authority: context.authority,
    });
    return { ok: true };
  };
}

describe('per-principal schedules (revalidate current authority)', () => {
  it('records the creating principal and runs each occurrence as it, inside its trusted context', async () => {
    const h = harness();
    const directory = memberships({ 'principal:test:human:alice': { 'ws-a': 'workspace-member' } });
    const observed: Observed[] = [];
    const valuation = schedule({
      id: 'portfolio.value-history.v1',
      input: type({ portfolioId: 'string' }),
      authority: { runAs: 'principal', revalidate: directory.revalidate },
    }, observingHandler(observed));
    expect(valuation.graphNode.definition.authority?.runAs).toBe('principal');
    expect(valuation.graphNode.definition.authority?.revalidate.source).toContain('recorded.trustedContext.workspaceRole');

    h.as(requestAdmission('alice', 'ws-a', 'workspace-member'));
    const configured = await valuation.schedule({ id: 'alice', revision: '1', input: { portfolioId: 'p-a' }, every: '1h' });
    expect(configured.management?.authority).toMatchObject({
      principal: { id: 'principal:test:human:alice', identity: { kind: 'human' } },
      trustedContext: { workspaceId: 'ws-a', workspaceRole: 'workspace-member' },
      trustedContextDigest: 'sha256:alice-ws-a',
      recordedBy: { principalId: 'principal:test:human:alice', kind: 'human' },
    });

    const receipts = await h.advance(3_600_000);
    expect(receipts).toEqual([expect.objectContaining({ state: 'succeeded', instanceId: 'alice' })]);
    expect(observed).toEqual([{
      principalId: 'principal:test:human:alice',
      kind: 'human',
      roles: ['authenticated', 'workspace-member'],
      workspaceId: 'ws-a',
      ambientPrincipalId: 'principal:test:human:alice',
      transport: 'schedule',
      authenticationMethod: 'archimancy-schedule-revalidated',
      audience: ['schedule-principal-test'],
      authority: {
        runAs: 'principal',
        principalId: 'principal:test:human:alice',
        trustedContext: { workspaceId: 'ws-a', workspaceRole: 'workspace-member', principalScope: 'ws-a' },
        managementReceiptId: configured.management?.id,
      },
    }]);
    // The revalidator runs under the bounded scheduler service admission, not as the principal.
    expect(directory.calls).toEqual([{
      principal: 'principal:test:human:alice',
      ambient: 'principal:schedule-principal-test:scheduler:test',
    }]);
  });

  it('refuses and pauses a revoked principal, never running as anyone else, until it is reconfigured', async () => {
    const h = harness();
    const directory = memberships({ 'principal:test:human:alice': { 'ws-a': 'workspace-member' } });
    const observed: Observed[] = [];
    const valuation = schedule({
      id: 'portfolio.value-history.v1',
      input: type({ portfolioId: 'string' }),
      authority: { runAs: 'principal', revalidate: directory.revalidate },
    }, observingHandler(observed));
    h.as(requestAdmission('alice', 'ws-a', 'workspace-member'));
    await valuation.schedule({ id: 'alice', revision: '1', input: { portfolioId: 'p-a' }, every: '1h' });

    delete directory.entries['principal:test:human:alice'];
    const [refused] = await h.advance(3_600_000);
    expect(refused).toMatchObject({
      state: 'skipped',
      refusal: { code: 'SCHEDULE_AUTHORITY_REVOKED', message: expect.stringContaining('not a member of ws-a') },
    });
    expect(observed).toEqual([]);
    const paused = h.runtime.snapshot().instances.find((entry) => entry.instance.id === 'alice');
    expect(paused?.paused).toMatchObject({ code: 'SCHEDULE_AUTHORITY_REVOKED', occurrenceId: refused?.occurrenceId });

    // Sticky: a re-added member does not silently resume; no revalidation runs while paused.
    directory.entries['principal:test:human:alice'] = { 'ws-a': 'workspace-member' };
    const callsWhilePaused = directory.calls.length;
    expect(await h.advance(3_600_000)).toEqual([]);
    expect(directory.calls).toHaveLength(callsWhilePaused);
    expect(observed).toEqual([]);

    // A fresh .schedule() (fresh authority) clears the pause.
    await valuation.schedule({ id: 'alice', revision: '2', input: { portfolioId: 'p-a' }, every: '1h' });
    expect(h.runtime.snapshot().instances.find((entry) => entry.instance.id === 'alice')?.paused).toBeUndefined();
    await h.advance(3_600_000);
    expect(observed.map((entry) => entry.principalId)).toEqual(['principal:test:human:alice']);
  });

  it('pauses when the recorded role no longer holds', async () => {
    const h = harness();
    const directory = memberships({ 'principal:test:human:alice': { 'ws-a': 'workspace-owner' } });
    const valuation = schedule({
      id: 'portfolio.value-history.v1',
      input: type({ portfolioId: 'string' }),
      authority: { runAs: 'principal', revalidate: directory.revalidate },
    }, async () => ({ ok: true }));
    h.as(requestAdmission('alice', 'ws-a', 'workspace-owner'));
    await valuation.schedule({ id: 'alice', revision: '1', input: { portfolioId: 'p-a' }, every: '1h' });
    directory.entries['principal:test:human:alice'] = { 'ws-a': 'workspace-member' };
    expect(await h.advance(3_600_000)).toEqual([expect.objectContaining({
      state: 'skipped',
      refusal: expect.objectContaining({ code: 'SCHEDULE_AUTHORITY_REVOKED', message: expect.stringContaining('role is now workspace-member') }),
    })]);
  });

  it('ignores schedule input that names another principal or scope', async () => {
    const h = harness();
    const directory = memberships({
      'principal:test:human:alice': { 'ws-a': 'workspace-member' },
      'principal:test:human:bob': { 'ws-b': 'workspace-owner' },
    });
    const observed: Observed[] = [];
    const impersonating = schedule({
      id: 'portfolio.value-history.v1',
      input: type({ principalId: 'string', workspaceId: 'string', 'principal?': 'unknown' }),
      authority: { runAs: 'principal', revalidate: directory.revalidate },
    }, observingHandler(observed));
    h.as(requestAdmission('alice', 'ws-a', 'workspace-member'));
    const configured = await impersonating.schedule({
      id: 'alice',
      revision: '1',
      input: { principalId: 'principal:test:human:bob', workspaceId: 'ws-b', principal: { id: 'principal:test:human:bob' } },
      every: '1h',
    });
    expect(configured.management?.authority?.principal.id).toBe('principal:test:human:alice');
    await h.advance(3_600_000);
    expect(observed).toEqual([expect.objectContaining({
      principalId: 'principal:test:human:alice',
      workspaceId: 'ws-a',
      ambientPrincipalId: 'principal:test:human:alice',
    })]);
  });

  it('records the causal principal of a managed execution caller and refuses a service caller', async () => {
    const h = harness();
    const directory = memberships({ 'principal:test:human:carol': { 'ws-c': 'workspace-owner' } });
    const observed: Observed[] = [];
    const valuation = schedule({
      id: 'portfolio.value-history.v1',
      input: type({ portfolioId: 'string' }),
      authority: { runAs: 'principal', revalidate: directory.revalidate },
    }, observingHandler(observed));
    h.as(executionAdmission('carol', 'ws-c'));
    const configured = await valuation.schedule({ id: 'carol', revision: '1', input: { portfolioId: 'p-c' }, every: '1h' });
    expect(configured.management?.authority).toMatchObject({
      principal: { id: 'principal:test:human:carol', identity: { kind: 'human' } },
      recordedBy: { principalId: 'principal:test:execution:processor:hook:1', kind: 'execution' },
    });
    await h.advance(3_600_000);
    expect(observed).toEqual([expect.objectContaining({ principalId: 'principal:test:human:carol', kind: 'human', workspaceId: 'ws-c' })]);

    h.as(serviceAdmission());
    await expect(valuation.schedule({ id: 'operator', revision: '1', input: { portfolioId: 'p-x' }, every: '1h' }))
      .rejects.toMatchObject({ code: 'SCHEDULE_PRINCIPAL_AUTHORITY_REQUIRED' });
  });

  it('never moves an instance to a different principal', async () => {
    const h = harness();
    const directory = memberships({});
    const valuation = schedule({
      id: 'portfolio.value-history.v1',
      input: type({ portfolioId: 'string' }),
      authority: { runAs: 'principal', revalidate: directory.revalidate },
    }, async () => ({ ok: true }));
    h.as(requestAdmission('alice', 'ws-a', 'workspace-member'));
    await valuation.schedule({ id: 'shared', revision: '1', input: { portfolioId: 'p' }, every: '1h' });
    h.as(requestAdmission('bob', 'ws-b', 'workspace-owner'));
    await expect(valuation.schedule({ id: 'shared', revision: '2', input: { portfolioId: 'p' }, every: '1h' }))
      .rejects.toMatchObject({ code: 'SCHEDULE_PRINCIPAL_CONFLICT' });
    await valuation.unschedule('shared');
    await expect(valuation.schedule({ id: 'shared', revision: '3', input: { portfolioId: 'p' }, every: '1h' }))
      .resolves.toMatchObject({ state: 'created' });
  });

  it('keeps fixed and service dynamic schedules on the scheduler service principal', async () => {
    const h = harness();
    const fixedObserved: Observed[] = [];
    const dynamicObserved: Observed[] = [];
    const fixed = schedule({ id: 'maintenance.v1', every: '1h' }, (context) => observingHandler(fixedObserved)({}, context));
    const serviceDynamic = schedule({ id: 'digest.v1', input: type({ workspaceId: 'string' }) }, observingHandler(dynamicObserved));
    expect(fixed.graphNode.definition.authority).toBeUndefined();
    expect(serviceDynamic.graphNode.definition.authority).toBeUndefined();
    await registerFixedApplicationSchedule(h.runtime, fixed);
    h.as(requestAdmission('alice', 'ws-a', 'workspace-member'));
    const configured = await serviceDynamic.schedule({ id: 'ws-a', revision: '1', input: { workspaceId: 'ws-a' }, every: '1h' });
    expect(configured.management?.authority).toBeUndefined();
    await h.advance(3_600_000);
    for (const observed of [fixedObserved, dynamicObserved]) {
      expect(observed).toEqual([expect.objectContaining({
        principalId: 'principal:schedule-principal-test:scheduler:test',
        kind: 'service',
        workspaceId: undefined,
        authenticationMethod: 'verified-scheduler-delivery',
        authority: undefined,
      })]);
    }
  });

  it('refuses principal authority on a fixed schedule and requires a revalidator', () => {
    expect(() => schedule({
      id: 'fixed.v1',
      every: '1h',
      authority: { runAs: 'principal', revalidate: () => ({ state: 'current', roles: [] }) },
    } as never, async () => ({}))).toThrow(/only a dynamic schedule may run as a principal/);
    expect(() => schedule({
      id: 'dynamic.v1',
      input: type({ id: 'string' }),
      authority: { runAs: 'principal' } as never,
    }, async () => ({}))).toThrow(/requires authority.revalidate/);
  });
});
