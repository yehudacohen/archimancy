import { V1MicroTime } from '@archimancy/runtime-kubernetes/workflow-gateway-admission';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { requireApplicationWorkflowGatewayRuntimeBinding } from '../src/application-workflow-gateway-provider.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { app, applicationGraphFor, Database, TransactionalDatabase, WorkflowEngine, WorkflowGateway, EventLog } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { ApplicationWorkflowObservationError } from '@archimancy/archimancy/workflow-runtime';
import type { ApplicationPrincipal } from '@archimancy/core';
import { canonicalJsonV1String } from '@archimancy/core';
import { ApplicationAuthorityService, InMemoryApplicationAuthorityRepository } from '@archimancy/operations';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { applicationOperationInputDigest } from '../../archimancy/src/application-operation-runtime.js';
import { applicationStaticAuthorityManifest, compileApplicationOperationCatalog, compileApplicationWorkloadAuthority } from '../src/application-operations/index.js';
import { applicationGraphWithRuntimeAuthorityDependencies } from '../src/application-runtime-authority-dependencies.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

function fixture(withDatabase = true, withTerminalRecovery = true, withSecondaryDatabase = false) {
  const application = app('start-authority', { namespace: 'start-authority' });
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'start-authority' }));
  const secondary = TransactionalDatabase.named('archive');
  // Labelled Kubernetes admission/lease fixture: select its actual gateway;
  // source-only Local worker generation performs no cluster or native effects.
  application.profile('kubernetes', profile => {
    profile.provide(WorkflowGateway, WorkflowGateway.kubernetes());
    profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-start-events', namespace: 'start-authority' }));
    if (withSecondaryDatabase) profile.provide(secondary, Database.postgres({
      name: 'start-archive', namespace: 'start-authority', database: 'archive',
    }));
  });
  if (withDatabase) {
    const records = pgTable('start_authority_records', { id: text('id').primaryKey() });
    const database = application.database.postgres(withSecondaryDatabase ? 'application' : 'main', { schema: { records } });
    application.model(records, { name: 'Record', database });
  }
  if (withSecondaryDatabase) {
    const archive = pgTable('start_archive_records', { id: text('id').primaryKey() });
    const database = application.database.bind('archive', { provider: application.inject(secondary), schema: { archive } });
    application.model(archive, { name: 'ArchivedRecord', database });
  }
  const start = application.workflow('resource.start.v1', {
    input: type({ id: 'string' }), output: type({ accepted: 'boolean' }),
  }, {
    // Exercise the product-shaped single-step lowering path. The recovery
    // contract must survive this task boundary into the generated gateway.
    retries: 5,
    ...(withTerminalRecovery
      ? { terminalRecovery: { mode: 'explicit' as const, replaySafeEffects: true as const, maxTotalAttempts: 2 as const } }
      : {}),
  }, async () => ({ accepted: true }));
  application.role('operator').can(start);
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Expected graph.');
  const graph = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('kubernetes'));
  // typecast: Preserve catalog and grant discriminators used by real workflow admission.
  const catalog = { ...compileApplicationOperationCatalog(graph), state: 'active' as const };
  const worker = graph.nodes.find(node => node.kind === 'workflowWorker');
  if (worker?.kind !== 'workflowWorker') throw new Error('Expected worker.');
  const manifest = applicationStaticAuthorityManifest(graph);
  if (!manifest) throw new Error('Expected static authority manifest.');
  const contract = workflowContract(graph, worker, catalog, compileApplicationWorkloadAuthority(graph, catalog), [{
    nodeId: 'server.api', operator: 'api', namespace: 'start-authority',
    serviceAccount: 'api', contracts: ['resource.start.v1'],
  }], manifest, 'local', requireApplicationWorkflowGatewayRuntimeBinding(graph));
  return { graph, catalog, manifest, contract, source: generatedWorkerSource(contract, 'local', createApplicationRequiredNativeEnvironment()) };
}

describe('generated root workflow caller admission', () => {
  it('retains authority storage even when the workflow has no model effects', () => {
    const { graph, contract, source } = fixture();
    expect(contract.operationEffects).toBeUndefined();
    const lowered = applicationGraphWithRuntimeAuthorityDependencies(graph);
    const model = graph.nodes.find(node => node.kind === 'model');
    if (model?.kind !== 'model') throw new Error('Expected authority model.');
    expect(lowered.edges).toContainEqual({ from: { nodeId: contract.worker.id },
      relationship: 'dependsOn', to: { nodeId: model.database.nodeId } });
    expect(contract.invocationAuthorityDatabase?.connectionEnvName).toBeTruthy();
    expect(source).toContain('const operationAuthority = createApplicationOperationAuthorityRuntime(');
    expect(source.indexOf('if (!await authorizeGatewayWorkflowStart(')).toBeLessThan(source.indexOf('const causalPrincipal = applicationCausalPrincipalContext(\n        sourceAdmission.principal'));
    expect(() => fixture(false)).toThrow(/exactly one canonical authority database/);
  });

  it('uses the canonical receipt database with an independent archive and no worker effects', () => {
    const { graph, contract } = fixture(true, true, true);
    const primary = graph.nodes.find(node => node.kind === 'model' && node.name === 'Record');
    const archive = graph.nodes.find(node => node.kind === 'model' && node.name === 'ArchivedRecord');
    if (primary?.kind !== 'model' || !primary.runtime || archive?.kind !== 'model' || !archive.runtime)
      throw new Error('Expected two models with selected databases.');
    expect(primary.database.nodeId).not.toBe(archive.database.nodeId);
    expect(primary.runtime.connectionEnvName).not.toBe(archive.runtime.connectionEnvName);
    expect(contract.operationEffects).toBeUndefined();
    expect(contract.signalEffects).toBeUndefined();
    expect(contract.invocationAuthorityDatabase?.connectionEnvName).toBe(primary.runtime.connectionEnvName);
    expect(contract.databaseConsumerNodeIds).toContain(primary.id);
    expect(contract.databaseConsumerNodeIds).not.toContain(archive.id);
    const dependencies = applicationGraphWithRuntimeAuthorityDependencies(graph).edges
      .filter(edge => edge.from.nodeId === contract.worker.id);
    expect(dependencies).toContainEqual({ from: { nodeId: contract.worker.id }, relationship: 'dependsOn', to: { nodeId: primary.database.nodeId } });
    expect(dependencies.some(edge => edge.to.nodeId === archive.database.nodeId)).toBe(false);
  });

  it('checks actual canonical role state with the original principal, including replay after revocation', async () => {
    const { catalog, manifest, source } = fixture();
    const repository = new InMemoryApplicationAuthorityRepository();
    const authority = new ApplicationAuthorityService(repository);
    await authority.reconcileStaticAuthorityManifest(manifest, catalog.revision, []);
    const operation = catalog.operations.find(candidate => candidate.id === 'archimancy://workflows/resource.start.v1/operations/start');
    if (!operation) throw new Error('Expected start operation.');
    const principals: ApplicationPrincipal[] = [];
    const operationAuthority = {
      async authorize(request: Parameters<ApplicationAuthorityService['authorize']>[0]) {
        principals.push(request.principal);
        return authority.authorize({ ...request, application: catalog.application, catalog, operation });
      },
    };
    const first = source.indexOf('const gatewayStartOperations =');
    const last = source.indexOf('\nconst gatewayRuntimeNamespace', first);
    expect(first).toBeGreaterThan(-1);
    expect(last).toBeGreaterThan(first);
    // Execute emitted admission logic against the maintained authority service.
    // Gateway signature verification and provider execution require separate E2E proof.
    const check = runInNewContext(`${source.slice(first, last)}; authorizeGatewayWorkflowStart`, {
      operationAuthority, applicationOperationInputDigest,
    });
    const principal = {
      ...testApplicationPrincipal('alice', { catalogRevision: catalog.revision }),
      roles: ['operator'], audience: ['api'],
    };
    const admission = { principal, trustedContext: { digest: principal.trustedContextDigest } };
    expect(await check('resource.start.v1', { id: 'one' }, admission, 'request-one')).toBe(true);
    expect(principals[0]).toBe(principal);
    expect(await check('resource.start.v1', { id: 'one', roles: ['operator'] }, {
      ...admission, principal: { ...principal, roles: [] },
      causalPrincipal: { ...principal, roles: ['operator'] },
    }, 'request-one')).toBe(false);
    expect(await check('resource.start.v1', { id: 'one' }, {
      ...admission, trustedContext: { digest: 'wrong-context' },
    }, 'request-one')).toBe(false);
    expect(await check('resource.start.v1', { id: 'one' }, {
      ...admission, authorizationReceipt: { audience: 'different-audience' },
    }, 'request-one')).toBe(false);
    expect(await check('resource.start.v1', { id: 'one' }, {
      ...admission, principal: { ...principal, roles: [] },
    }, 'request-one')).toBe(false);
    const role = (await repository.snapshot()).roles.find(candidate => candidate.name === 'operator');
    if (!role) throw new Error('Expected canonical role.');
    await repository.putRole({ ...role, retiredAt: new Date().toISOString() });
    expect(await check('resource.start.v1', { id: 'one' }, admission, 'request-one')).toBe(false);
    const permission = (await repository.snapshot()).permissions[0];
    if (!permission) throw new Error('Expected permission.');
    const grant = {
      // typecast: Preserve catalog and grant discriminators used by real workflow admission.
      apiVersion: 'archimancy.grant/v1alpha1' as const,
      // typecast: Preserve catalog and grant discriminators used by real workflow admission.
      id: 'grant:retained-start', origin: 'application' as const,
      identity: principal.identity, permissionId: permission.id,
      // typecast: Preserve catalog and grant discriminators used by real workflow admission.
      operationIds: [operation.id], scope: { kind: 'all' as const },
      issuedBy: manifest.identities[0] ?? principal.identity,
      catalogRevision: catalog.revision, authorityRevision: principal.authorityRevision,
      createdAt: new Date().toISOString(),
    };
    await repository.putGrant(grant);
    expect(await check('resource.start.v1', { id: 'one' }, admission, 'request-one')).toBe(true);
    await repository.putGrant({ ...grant, revokedAt: new Date().toISOString() });
    expect(await check('resource.start.v1', { id: 'one' }, admission, 'request-one')).toBe(false);
  });
});


describe('generated gateway retained intent equality', () => {
  type Lease = { metadata: { name: string; uid?: string; resourceVersion?: string; annotations: Record<string, string> }; spec?: object };
  function harness(leases = new Map<string, Lease>(), withTerminalRecovery = true) {
    const { source } = fixture(true, withTerminalRecovery);
    const recoveryFirst = source.indexOf('const gatewayTerminalRecovery =');
    const recoveryLast = source.indexOf('\nlet gatewayAdmissionCleanupCursor', recoveryFirst);
    if (recoveryFirst < 0 || recoveryLast <= recoveryFirst) throw new Error('Expected emitted terminal recovery policy.');
    const recoveryDeclaration = source.slice(recoveryFirst, recoveryLast);
    const first = source.indexOf('function gatewayKubernetesStatus(');
    const last = source.indexOf('function controllerGatewayAdmission(', first);
    let writes = 0;
    let revision = 0;
    const providerRuns = new Map<string, string>();
    const providerRunTimes = new Map<string, number>();
    const providerLookupSince: Date[] = [];
    const phases = new Map<string, string>();
    const gatewayCoordination = {
      async createNamespacedLease({ body }: { body: Lease }) {
        if (leases.has(body.metadata.name)) throw { code: 409 };
        writes += 1;
        const created = { ...structuredClone(body), metadata: { ...structuredClone(body.metadata), uid: 'uid-one', resourceVersion: String(++revision) } };
        leases.set(body.metadata.name, created);
        return structuredClone(created);
      },
      async readNamespacedLease({ name }: { name: string }) {
        if (!leases.has(name)) throw { code: 404 };
        return structuredClone(leases.get(name));
      },
      async replaceNamespacedLease({ name, body }: { name: string; body: Lease }) {
        const current = leases.get(name);
        if (current?.metadata.resourceVersion !== body.metadata.resourceVersion) throw { code: 409 };
        writes += 1;
        const updated = { ...structuredClone(body), metadata: { ...structuredClone(body.metadata), resourceVersion: String(++revision) } };
        leases.set(name, updated);
        return structuredClone(updated);
      },
    };
    const hatchet = { runs: { list: async ({ additionalMetadata, since }: { additionalMetadata: Record<string, string>; since: Date }) => {
      providerLookupSince.push(since);
      const identity = additionalMetadata['archimancy.admission-id'] ?? '';
      return { rows: providerRuns.has(identity) && (providerRunTimes.get(identity) ?? Date.now()) >= since.getTime()
        ? [{ workflowRunExternalId: providerRuns.get(identity) }]
        : [] };
    } } };
    const bindings = {
      createHash, canonicalJsonV1String, gatewayCoordination,
      gatewayRuntimeNamespace: 'test', gatewayAdmissionOwner: 'worker-one',
      gatewayAdmissionInFlight: new Map(), Date, V1MicroTime,
      workflowGatewayStageError: (_code: string, cause: unknown) => cause,
      hatchet, ApplicationWorkflowObservationError,
      observeHatchetWorkflowRun: async (_client: unknown, runId: string) => ({ phase: phases.get(runId) ?? 'Running' }),
    };
    // Same realm as the maintained canonical JSON validator: cross-realm object
    // prototypes are deliberately rejected by that validator.
    const api = new Function(...Object.keys(bindings), `${recoveryDeclaration}; ${source.slice(first, last)};
      return { convergeGatewayAdmission, gatewayAdmissionIntent, gatewayAdmissionIdentity, lookupGatewayAdmission, recoverGatewayAdmission, gatewayTerminalRecovery };
    `)(...Object.values(bindings));
    const admission = {
      principal: testApplicationPrincipal('alice'),
      trustedContext: { digest: 'workspace-one' },
    };
    const intent = (input = { id: 'one' }, currentAdmission = admission) =>
      api.gatewayAdmissionIntent(input, currentAdmission);
    const converge = (binding: string, start: () => Promise<{ id: string }>) =>
      api.convergeGatewayAdmission('api', 'resource.start.v1', 'original-key', binding, start);
    const recover = (request: { expectedRunId: string; expectedAttempt: 1; recoveryRequestId: string }, start: (admissionId: string) => Promise<{ id: string }>) =>
      api.recoverGatewayAdmission('api', 'resource.start.v1', 'original-key', intent(), request, async (admissionId: string) => {
        const run = await start(admissionId);
        providerRuns.set(admissionId, run.id);
        providerRunTimes.set(admissionId, Date.now());
        return run;
      });
    return { api, leases, intent, admission, converge, recover, phases, providerRuns, providerRunTimes, providerLookupSince, writes: () => writes };
  }

  it('carries only an authored single-step recovery opt-in into the executable gateway policy', async () => {
    const enabled = harness();
    expect(enabled.api.gatewayTerminalRecovery).toEqual({
      'resource.start.v1': {
        mode: 'explicit',
        replaySafeEffects: true,
        maxTotalAttempts: 2,
      },
    });
    const original = await enabled.converge(enabled.intent(), async () => ({ id: 'enabled-original' }));
    enabled.phases.set(original.id, 'Failed');
    await expect(enabled.recover({
      expectedRunId: original.id,
      expectedAttempt: 1,
      recoveryRequestId: 'enabled-recovery',
    }, async () => ({ id: 'enabled-successor' }))).resolves.toMatchObject({
      id: 'enabled-successor',
      attempt: 2,
    });

    const disabled = harness(new Map(), false);
    expect(disabled.api.gatewayTerminalRecovery).toEqual({});
    const disabledOriginal = await disabled.converge(disabled.intent(), async () => ({ id: 'disabled-original' }));
    disabled.phases.set(disabledOriginal.id, 'Failed');
    await expect(disabled.recover({
      expectedRunId: disabledOriginal.id,
      expectedAttempt: 1,
      recoveryRequestId: 'disabled-recovery',
    }, async () => ({ id: 'must-not-start' }))).rejects.toThrow('WORKFLOW_RECOVERY_NOT_ENABLED');
  });

  it('reattaches the same retained run but rejects changed input, owner or scope before a second dispatch', async () => {
    const h = harness();
    let starts = 0;
    const start = async () => ({ id: `run-${++starts}` });
    const original = await h.converge(h.intent(), start);
    expect(await h.converge(h.intent(), start)).toEqual(original);
    for (const changed of [
      h.intent({ id: 'two' }),
      h.intent({ id: 'one' }, { ...h.admission, principal: testApplicationPrincipal('bob') }),
      h.intent({ id: 'one' }, { ...h.admission, trustedContext: { digest: 'workspace-two' } }),
    ]) await expect(h.converge(changed, start)).rejects.toThrow('WORKFLOW_ADMISSION_INTENT_CONFLICT');
    expect(starts).toBe(1);
    expect(h.writes()).toBe(2);
  });

  it('enforces the retained binding in a fresh worker without its predecessor in-flight map', async () => {
    const first = harness();
    const original = await first.converge(first.intent(), async () => ({ id: 'retained-after-restart' }));
    const restarted = harness(first.leases);
    const mustNotStart = async () => { throw new Error('must not redispatch'); };
    expect(await restarted.converge(restarted.intent(), mustNotStart)).toEqual(original);
    await expect(restarted.converge(restarted.intent({ id: 'changed' }), mustNotStart))
      .rejects.toThrow('WORKFLOW_ADMISSION_INTENT_CONFLICT');
    expect(restarted.writes()).toBe(0);
  });

  it('does not join a conflicting in-flight request and coalesces equal duplicates', async () => {
    const h = harness();
    let finish!: (run: { id: string }) => void;
    let starts = 0;
    const start = () => { starts += 1; return new Promise<{ id: string }>(resolve => { finish = resolve; }); };
    const original = h.converge(h.intent(), start);
    const duplicate = h.converge(h.intent(), start);
    await expect(h.converge(h.intent({ id: 'two' }), start)).rejects.toThrow('WORKFLOW_ADMISSION_INTENT_CONFLICT');
    await Promise.resolve();
    finish({ id: 'retained' });
    expect(await duplicate).toEqual(await original);
    expect(starts).toBe(1);
  });

  it('preserves unbound legacy rows and rejects adopting them from a new caller', async () => {
    const h = harness();
    const { leaseName, id } = h.api.gatewayAdmissionIdentity('api', 'resource.start.v1', 'original-key');
    const legacy = { metadata: { name: leaseName, annotations: {
      'archimancy.com/admission-id': id,
      'archimancy.com/workflow-contract': 'resource.start.v1',
      'archimancy.com/provider-run-id': 'original-failed-run',
    } } };
    h.leases.set(leaseName, structuredClone(legacy));
    await expect(h.converge(h.intent(), async () => { throw new Error('must not dispatch'); }))
      .rejects.toThrow('WORKFLOW_ADMISSION_INTENT_UNBOUND');
    expect(h.leases.get(leaseName)).toEqual(legacy);
    expect(h.writes()).toBe(0);
  });

  it('looks up only retained evidence without creating or dispatching work', async () => {
    const h = harness();
    const lookup = (intent = h.intent()) => h.api.lookupGatewayAdmission(
      'api', 'resource.start.v1', 'original-key', intent,
    );
    expect(await lookup()).toEqual({ state: 'unobserved' });
    expect(h.writes()).toBe(0);
    const original = await h.converge(h.intent(), async () => ({ id: 'original-failed-run' }));
    expect(await lookup()).toEqual({ state: 'admitted', ...original });
    await expect(lookup(h.intent({ id: 'different' }))).rejects.toThrow('WORKFLOW_ADMISSION_INTENT_CONFLICT');
    expect(h.writes()).toBe(2);
    const { leaseName } = h.api.gatewayAdmissionIdentity('api', 'resource.start.v1', 'original-key');
    const lease = h.leases.get(leaseName);
    if (!lease) throw new Error('Expected retained lease.');
    delete lease.metadata.annotations['archimancy.com/provider-run-id'];
    expect(await lookup()).toEqual({ state: 'unresolved' });
    delete lease.metadata.annotations['archimancy.com/admission-intent'];
    await expect(lookup()).rejects.toThrow('WORKFLOW_ADMISSION_INTENT_UNBOUND');
    expect(h.writes()).toBe(2);
  });

  it('excludes fresh session and authority revisions from stable intent while retaining identity and canonical input', () => {
    const h = harness();
    expect(h.intent({ id: 'one' }, { ...h.admission, principal: {
      ...h.admission.principal, sessionId: 'renewed-session', authorityRevision: 'new-revision',
      admittedAt: '2026-09-06T12:00:00Z', roles: [],
    } })).toBe(h.intent());
    expect(h.api.gatewayAdmissionIntent({ b: 2, a: 1 }, h.admission))
      .toBe(h.api.gatewayAdmissionIntent({ a: 1, b: 2 }, h.admission));
  });

  it('keeps ordinary replay on attempt one while one explicit failed-run recovery converges by request identity', async () => {
    const h = harness();
    const original = await h.converge(h.intent(), async () => ({ id: 'original-failed' }));
    h.phases.set('original-failed', 'Failed');
    expect(await h.converge(h.intent(), async () => { throw new Error('ordinary replay must not dispatch'); }))
      .toEqual(original);
    const request = { expectedRunId: 'original-failed', expectedAttempt: 1 as const, recoveryRequestId: 'recover-one' };
    let starts = 0;
    const recovered = await h.recover(request, async admissionId => {
      starts += 1;
      expect(admissionId).not.toBe(h.api.gatewayAdmissionIdentity('api', 'resource.start.v1', 'original-key').id);
      return { id: 'recovered-run' };
    });
    expect(recovered).toMatchObject({ id: 'recovered-run', attempt: 2 });
    expect(await h.recover(request, async () => { throw new Error('duplicate must not dispatch'); })).toEqual(recovered);
    await expect(h.recover({ ...request, recoveryRequestId: 'recover-two' }, async () => ({ id: 'forbidden' })))
      .rejects.toThrow('WORKFLOW_RECOVERY_ATTEMPTS_EXHAUSTED');
    expect(await h.api.lookupGatewayAdmission('api', 'resource.start.v1', 'original-key', h.intent()))
      .toMatchObject({ state: 'admitted', id: 'original-failed' });
    expect(starts).toBe(1);
  });

  it('fails closed for nonterminal or stale recovery requests without reserving a successor', async () => {
    for (const phase of ['Admitted', 'Running', 'Succeeded', 'Cancelled']) {
      const h = harness();
      await h.converge(h.intent(), async () => ({ id: 'original-run' }));
      h.phases.set('original-run', phase);
      await expect(h.recover({ expectedRunId: 'original-run', expectedAttempt: 1, recoveryRequestId: 'recover-one' }, async () => ({ id: 'forbidden' })))
        .rejects.toThrow('WORKFLOW_RECOVERY_RUN_NOT_ELIGIBLE');
      expect(JSON.stringify([...h.leases.values()])).not.toContain('recovery-request-id');
    }
    const h = harness();
    await h.converge(h.intent(), async () => ({ id: 'original-failed' }));
    h.phases.set('original-failed', 'Failed');
    await expect(h.recover({ expectedRunId: 'stale-run', expectedAttempt: 1, recoveryRequestId: 'recover-one' }, async () => ({ id: 'forbidden' })))
      .rejects.toThrow('WORKFLOW_RECOVERY_EXPECTED_RUN_CONFLICT');
  });

  it('does not redispatch an unknown provider create and adopts only exact-attempt provider evidence', async () => {
    const h = harness();
    await h.converge(h.intent(), async () => ({ id: 'original-timeout' }));
    h.phases.set('original-timeout', 'TimedOut');
    const request = { expectedRunId: 'original-timeout', expectedAttempt: 1 as const, recoveryRequestId: 'recover-lost-ack' };
    let starts = 0;
    await expect(h.recover(request, async admissionId => {
      starts += 1;
      h.providerRuns.set(admissionId, 'provider-created-before-lost-ack');
      h.providerRunTimes.set(admissionId, Date.parse('2026-01-02T00:00:00.000Z'));
      throw new Error('lost acknowledgement');
    })).rejects.toThrow('lost acknowledgement');
    const retainedLease = [...h.leases.values()][0];
    if (!retainedLease) throw new Error('Expected retained lease.');
    retainedLease.metadata.annotations['archimancy.com/recovery-reserved-at'] = '2026-01-01T00:00:00.000Z';
    expect((await h.recover(request, async () => { starts += 1; return { id: 'forbidden' }; })).id)
      .toBe('provider-created-before-lost-ack');
    expect(starts).toBe(1);
    expect(h.providerLookupSince.at(-1)?.toISOString()).toBe('2026-01-01T00:00:00.000Z');

    const unknown = harness();
    await unknown.converge(unknown.intent(), async () => ({ id: 'original-failed' }));
    unknown.phases.set('original-failed', 'Failed');
    const unknownRequest = { ...request, expectedRunId: 'original-failed', recoveryRequestId: 'recover-unknown' };
    await expect(unknown.recover(unknownRequest, async () => {
      starts += 1;
      throw new Error('create outcome unknown');
    })).rejects.toThrow('create outcome unknown');
    await expect(unknown.recover(unknownRequest, async () => ({ id: 'forbidden' })))
      .rejects.toThrow('WORKFLOW_RECOVERY_PROVIDER_OUTCOME_UNKNOWN');
  });

  it('allows only one concurrent CAS reservation and keeps an unresolved successor from cleanup', async () => {
    const h = harness();
    await h.converge(h.intent(), async () => ({ id: 'original-failed' }));
    h.phases.set('original-failed', 'Failed');
    const request = { expectedRunId: 'original-failed', expectedAttempt: 1 as const, recoveryRequestId: 'recover-concurrent' };
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let starts = 0;
    const first = h.recover(request, async () => {
      starts += 1;
      await held;
      return { id: 'successor' };
    });
    await Promise.resolve();
    const second = h.recover(request, async () => { starts += 1; return { id: 'forbidden' }; });
    await expect(second).rejects.toThrow('WORKFLOW_RECOVERY_PROVIDER_OUTCOME_UNKNOWN');
    release();
    expect((await first).id).toBe('successor');
    expect(starts).toBe(1);
    const { source } = fixture();
    expect(source).toContain("annotations['archimancy.com/recovery-request-id'] && !annotations['archimancy.com/recovery-provider-run-id']");
  });
});


describe('generated gateway lookup route', () => {
  it('requires verified current admission before lookup and does not disclose results or reusable run references', async () => {
    const { source } = fixture();
    const first = source.indexOf('async function handleGatewayRequest(');
    const last = source.indexOf('const gatewayServer =', first);
    const principal = testApplicationPrincipal('alice');
    const admission = { principal, operation: { transport: 'http' }, trustedContext: { digest: 'scope' } };
    let authorized = true;
    let validSignature = true;
    let lookups = 0;
    let observations = 0;
    let providerUnavailable = false;
    let phase = 'Succeeded';
    let output: unknown = { secret: 'private-output' };
    let retained: object = { state: 'unobserved' };
    let requestBody: object = { input: { id: 'one' }, admission: 'verified-envelope' };
    let recoveryLeaseAnnotations: Record<string, string> = {
      'archimancy.com/admission-id': 'admission-one',
      'archimancy.com/workflow-contract': 'resource.start.v1',
      'archimancy.com/admission-intent': 'retained-intent',
      'archimancy.com/recovery-request-id': 'recovery-one',
      'archimancy.com/recovery-provider-run-id': 'successor-run',
      'archimancy.com/recovery-admitted-at': '2026-09-09T03:45:00Z',
    };
    let recoveryCalls = 0;
    const bindings = {
      ready: true, stopping: false, URL, Date, console,
      workflowAdmissionRejectionCode: () => 'request-rejected',
      ApplicationWorkflowObservationError,
      authenticateGatewayRequest: async () => 'workload',
      gatewayContracts: new Set(['resource.start.v1']),
      gatewayCallerContracts: new Map([['workload', new Set(['resource.start.v1'])]]),
      gatewayCallerOperators: new Set(),
      gatewayQueryObservationGrants: new Map(),
      gatewayInputSchemas: { 'resource.start.v1': {} },
      gatewayOutputSchemas: { 'resource.start.v1': 'output-schema' },
      gatewayBody: async () => requestBody,
      validate: (schema: unknown, value: object) => {
        if (schema === 'output-schema' && (!value || typeof value !== 'object' || !('secret' in value))) throw new Error('invalid output');
        return value;
      },
      gatewayAdmission: { verify: async () => {
        if (!validSignature) throw new Error('invalid signature');
        return { payload: admission };
      } },
      authorizeGatewayWorkflowStart: async (_contract: string, _input: object, current: object) => {
        expect(current).toBe(admission);
        return authorized;
      },
      gatewayAdmissionIntent: () => 'retained-intent',
      gatewayTerminalRecovery: { 'resource.start.v1': { mode: 'explicit', replaySafeEffects: true, maxTotalAttempts: 2 } },
      gatewayRecoveryCandidateRequest: (value: object) => value,
      gatewayRecoveryRequest: (value: object) => value,
      gatewayAdmissionIdentity: () => ({ id: 'admission-one', leaseName: 'lease-one' }),
      readGatewayAdmissionLease: async () => ({ metadata: { annotations: recoveryLeaseAnnotations } }),
      gatewayLeaseAnnotations: (lease: { metadata: { annotations: object } }) => lease.metadata.annotations,
      assertGatewayAdmissionIntent: () => undefined,
      sealGatewayReference: async (value: { runId: string }) => 'sealed-' + value.runId,
      gatewayAdmissionOwnerDigest: () => 'owner-digest',
      applicationOperationInputDigest: () => 'input-digest',
      recoverGatewayAdmission: async () => {
        recoveryCalls += 1;
        return { id: 'exact-attempt-provider-run', admittedAt: '2026-09-09T03:46:00Z', attempt: 2 };
      },
      applicationCausalPrincipalContext: () => ({}),
      gatewayRuntime: { start: async () => { throw new Error('must not start another provider run'); } },
      lookupGatewayAdmission: async () => { lookups += 1; return retained; },
      observeHatchetWorkflowRun: async (_client: unknown, id: string, _at: string, options: { requireCompletedResult: boolean }) => {
        expect(id).toBe('original-provider-run');
        expect(typeof options?.requireCompletedResult === 'boolean' || options === undefined).toBe(true);
        observations += 1;
        if (providerUnavailable) throw new ApplicationWorkflowObservationError('providerUnavailable', 'private-provider-id', 'private-provider-error');
        return { phase, result: output, progress: 'private-progress',
          error: { message: 'private-error' }, admittedAt: '2026-09-06T00:00:00Z' };
      },
      hatchet: {},
      openGatewayReference: async () => ({ runId: 'original-provider-run', admittedAt: '2026-09-05T00:00:00Z' }),
      authorizeGatewayWorkflowReference: async () => authorized,
      gatewayJson: (_response: unknown, status: number, body: object) => ({ status, body }),
    };
    // Deliberately omit all start/create/persist/replay and reference-signing
    // bindings: invoking any of them fails this read-only route regression.
    const failureStart = source.indexOf('function boundedGatewayFailureDetail(');
    const failureEnd = source.indexOf('\n}', failureStart);
    expect(failureStart).toBeGreaterThan(-1);
    expect(failureEnd).toBeGreaterThan(failureStart);
    const failureDetail = source.slice(failureStart, failureEnd + 2);
    const handle = new Function(...Object.keys(bindings), `${failureDetail}\n${source.slice(first, last)};
      return handleGatewayRequest;
    `)(...Object.values(bindings));
    const request = { method: 'POST', url: '/v1/workflows/resource.start.v1/runs/lookup',
      headers: { 'idempotency-key': 'original-key' } };
    expect(await handle(request, {})).toEqual({ status: 200, body: { state: 'unobserved' } });
    expect(lookups).toBe(1); expect(observations).toBe(0);
    authorized = false;
    expect((await handle(request, {})).status).toBe(403);
    expect(lookups).toBe(1);
    authorized = true; validSignature = false;
    expect((await handle(request, {})).body.error).toBe('admission-invalid');
    expect(lookups).toBe(1);
    validSignature = true;
    retained = { state: 'admitted', id: 'original-provider-run', admittedAt: '2026-09-06T00:00:00Z' };
    const observed = await handle(request, {});
    expect(observed.status).toBe(200);
    expect(observed.body).toEqual({ state: 'admitted', admittedAt: '2026-09-06T00:00:00Z',
      observedAt: expect.any(String), observation: { state: 'available' }, status: { phase: 'Succeeded' } });
    expect(observations).toBe(1);
    expect(JSON.stringify(observed)).not.toMatch(/private-|original-provider-run/);
    requestBody = { input: { id: 'one' }, admission: 'verified-envelope', recovery: {
      expectedAttempt: 1, recoveryRequestId: 'recovery-one',
    } };
    const recovered = await handle({ ...request, url: '/v1/workflows/resource.start.v1/runs/recovery-candidate' }, {});
    expect(recovered).toEqual({ status: 200, body: {
      state: 'recovered', id: 'sealed-successor-run', admittedAt: '2026-09-09T03:45:00Z', attempt: 2,
    } });
    expect(observations).toBe(1);
    recoveryLeaseAnnotations = {
      ...recoveryLeaseAnnotations,
      'archimancy.com/recovery-admission-id': 'attempt-two-admission',
      'archimancy.com/recovery-reserved-at': '2026-09-08T00:00:00Z',
    };
    delete recoveryLeaseAnnotations['archimancy.com/recovery-provider-run-id'];
    delete recoveryLeaseAnnotations['archimancy.com/recovery-admitted-at'];
    const reserved = await handle({ ...request, url: '/v1/workflows/resource.start.v1/runs/recovery-candidate' }, {});
    expect(reserved).toMatchObject({ status: 200, body: { state: 'reserved', expectedAttempt: 1 } });
    expect(observations).toBe(1);
    requestBody = { input: { id: 'one' }, admission: 'verified-envelope', recovery: {
      expectedRun: reserved.body.expectedRun, expectedAttempt: 1, recoveryRequestId: 'recovery-one',
    } };
    const recoveredLostAck = await handle({ ...request, url: '/v1/workflows/resource.start.v1/runs/recover' }, {});
    expect(recoveredLostAck).toMatchObject({ status: 202, body: { id: 'sealed-exact-attempt-provider-run' } });
    expect(recoveryCalls).toBe(1);
    expect(observations).toBe(1);
    requestBody = { input: { id: 'one' }, admission: 'verified-envelope' };
    const get = { method: 'GET', url: '/v1/workflows/resource.start.v1/runs/sealed-reference',
      headers: { 'x-archimancy-workflow-admission': 'current-envelope' } };
    authorized = false;
    expect((await handle(get, {})).status).toBe(403);
    expect(observations).toBe(1);
    authorized = true;
    expect((await handle({ ...get, headers: {} }, {})).status).toBe(403);
    expect(observations).toBe(1);
    const ownerRead = await handle(get, {});
    expect(ownerRead.status).toBe(200);
    expect(ownerRead.body.admittedAt).toBe('2026-09-05T00:00:00Z');
    expect(observations).toBe(2);
    providerUnavailable = true;
    const ownerUnavailable = await handle(get, {});
    expect(ownerUnavailable).toEqual({ status: 200, body: {
      phase: 'Admitted', admittedAt: '2026-09-05T00:00:00Z',
    } });
    expect(JSON.stringify(ownerUnavailable)).not.toMatch(/private-|original-provider-run|error/);
    expect(observations).toBe(3);
    const unavailable = await handle(request, {});
    expect(unavailable).toEqual({ status: 200, body: {
      state: 'admitted', admittedAt: '2026-09-06T00:00:00Z', observedAt: expect.any(String),
      observation: { state: 'unavailable', reason: 'providerUnavailable' },
    } });
    expect(JSON.stringify(unavailable)).not.toMatch(/private-|phase|result|retryable/);
    authorized = false;
    expect((await handle(request, {})).status).toBe(403);
    expect(observations).toBe(4);
    const resultRequest = { ...request, url: '/v1/workflows/resource.start.v1/runs/result-lookup' };
    expect((await handle(resultRequest, {})).status).toBe(403);
    expect(observations).toBe(4);
    authorized = true;
    expect((await handle(resultRequest, {})).body.observation.state).toBe('unavailable');
    providerUnavailable = false;
    for (const state of ['unobserved', 'unresolved']) {
      retained = { state };
      expect((await handle(resultRequest, {})).body).toEqual({ state });
    }
    retained = { state: 'admitted', id: 'original-provider-run', admittedAt: '2026-09-06T00:00:00Z' };
    for (phase of ['Admitted', 'Running', 'Failed', 'Cancelled', 'TimedOut']) {
      const pending = await handle(resultRequest, {});
      expect(pending.body.status.phase).toBe(phase);
      expect(JSON.stringify(pending)).not.toMatch(/private-|result|original-provider-run/);
    }
    phase = 'Succeeded';
    const complete = await handle(resultRequest, {});
    expect(complete.body.result).toEqual({ secret: 'private-output' });
    expect(JSON.stringify(complete)).not.toMatch(/private-progress|private-error|original-provider-run/);
    expect((await handle(request, {})).body).not.toHaveProperty('result');
    output = {};
    expect((await handle(resultRequest, {})).status).toBe(400);
    validSignature = false;
    expect((await handle(resultRequest, {})).status).toBe(403);
  });
});


describe('generated retained reference owner admission', () => {
  it('binds the original identity and scope before consulting current authority with the retained input digest', async () => {
    const { source } = fixture();
    const begin = source.indexOf('function gatewayAdmissionOwnerDigest(');
    const end = source.indexOf('function gatewayAdmissionIntent(', begin);
    const admission = { principal: testApplicationPrincipal('alice'), trustedContext: { digest: 'scope-one' } };
    let currentAllowed = true;
    const calls: unknown[][] = [];
    const bindings = { createHash, canonicalJsonV1String,
      authorizeGatewayWorkflowInputDigest: async (...args: unknown[]) => { calls.push(args); return currentAllowed; } };
    const api = new Function(...Object.keys(bindings), `${source.slice(begin, end)};
      return { gatewayAdmissionOwnerDigest, authorizeGatewayWorkflowReference };
    `)(...Object.values(bindings));
    const reference = { runId: 'original-run', ownerDigest: api.gatewayAdmissionOwnerDigest(admission), inputDigest: 'original-input-digest' };
    expect(await api.authorizeGatewayWorkflowReference('resource.start.v1', reference, admission)).toBe(true);
    expect(calls[0]).toEqual(['resource.start.v1', 'original-input-digest', admission, 'observe:original-run']);
    currentAllowed = false;
    expect(await api.authorizeGatewayWorkflowReference('resource.start.v1', reference, admission)).toBe(false);
    currentAllowed = true;
    expect(await api.authorizeGatewayWorkflowReference('resource.start.v1', reference, {
      ...admission, principal: testApplicationPrincipal('bob'),
    })).toBe(false);
    expect(await api.authorizeGatewayWorkflowReference('resource.start.v1', reference, {
      ...admission, trustedContext: { digest: 'different-scope' },
    })).toBe(false);
    expect(await api.authorizeGatewayWorkflowReference('resource.start.v1', { runId: 'legacy' }, admission)).toBe(false);
    expect(calls).toHaveLength(2);
  });
});
