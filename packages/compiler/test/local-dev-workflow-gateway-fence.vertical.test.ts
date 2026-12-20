// typecast-file-boundary: Execute the complete generated HTTP handler with inert auth/storage/SDK boundaries. No listener, client init, engine, credentials or provider effects.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { prepareLocalDevHatchetRootDispatch } from '../../runtime-hatchet/src/local-dev-worker-root.js';
import { generatedLocalDevWorkflowQualificationSource } from '../src/application-workflows/source.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { localDevWorkflowContract } from './fixtures/local-dev-workflow-contract.js';
const id = '11111111-2222-4333-8444-555555555555';
function deferred() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }
function fixture() {
  const runNoWait = vi.fn(async () => ({ runId: Promise.resolve(id) }));
  const client = Object.assign(Object.create(HatchetClient.prototype), { _config: {}, runNoWait }) as HatchetClient;
  const owner = prepareLocalDevHatchetRootDispatch(client), reservation = deferred(), persistence = deferred();
  const principal = { operation: { transport: 'http' }, principal: {}, trustedContext: {}, correlationId: 'neutral' };
  const auth = vi.fn(async () => 'caller'), authorize = vi.fn(async () => true), logs = vi.fn(), reserve = vi.fn(), persist = vi.fn();
  let held = false;
  const dispatch = async (start: (admissionId: string) => Promise<{ id: string }>) => {
    reserve(); if (held) await reservation.promise;
    const result = await start('neutral-admission'); persist(); if (held) await persistence.promise;
    return { id: result.id, admittedAt: '2026-10-17T00:00:00Z' };
  };
  const source = generatedLocalDevWorkflowQualificationSource(localDevWorkflowContract(1, true), createApplicationRequiredNativeEnvironment());
  const tree = ts.createSourceFile('qualification.ts', source, ts.ScriptTarget.Latest, true);
  const names = ['gatewayJson', 'boundedGatewayFailureDetail', 'workflowGatewayStageError', 'handleGatewayRequest'];
  const functions = tree.statements.filter((value): value is ts.FunctionDeclaration => ts.isFunctionDeclaration(value) && Boolean(value.name && names.includes(value.name.text)));
  expect(functions).toHaveLength(names.length);
  const environment = {
    localDevRootDispatch: owner, ready: true, stopping: false, console: { error: logs },
    authenticateGatewayRequest: auth, gatewayContracts: new Set(['neutral-effect']), gatewayCallerContracts: new Map([['caller', new Set(['neutral-effect'])]]),
    gatewayQueryObservationGrants: new Map(), gatewayInputSchemas: { 'neutral-effect': {} }, gatewayRuntime: owner.gateway,
    gatewayBody: async () => ({ input: { value: 1 }, admission: 'neutral-signed', recovery: {} }),
    validate: (_schema: unknown, value: unknown) => value, gatewayAdmission: { verify: async () => ({ payload: principal }) },
    authorizeGatewayWorkflowStart: authorize, gatewayAdmissionIntent: () => 'intent', applicationCausalPrincipalContext: () => ({}),
    applicationWorkflowCausalPrincipalMetadata: Symbol('causal'), applicationWorkflowDeliveryProofMetadata: Symbol('proof'),
    applicationWorkflowProviderAdmissionMetadata: Symbol('provider'), applicationWorkflowTelemetryMetadata: Symbol('telemetry'),
    authenticatedWorkflowMetadata: () => ({}), applicationOperationInputDigest: () => 'input', gatewayAdmissionOwnerDigest: () => 'owner',
    convergeGatewayAdmission: async (_caller: unknown, _contract: unknown, _key: unknown, _intent: unknown, start: Parameters<typeof dispatch>[0]) => dispatch(start),
    recoverGatewayAdmission: async (_caller: unknown, _contract: unknown, _key: unknown, _intent: unknown, _request: unknown, start: Parameters<typeof dispatch>[0]) => dispatch(start),
    gatewayRecoveryRequest: () => ({ expectedRun: 'signed-prior' }), openGatewayReference: async () => ({ runId: id }), authorizeGatewayWorkflowReference: async () => true,
    lookupGatewayAdmission: vi.fn(async () => ({ state: 'unobserved' })), sealGatewayReference: async () => 'signed-reference',
    workflowAdmissionRejectionCode: () => 'neutral-rejection',
  };
  const handle = new Function(...Object.keys(environment), `${functions.map(value => value.getText(tree)).join('\n')}\nreturn handleGatewayRequest;`)(...Object.values(environment)) as (request: object, response: object) => Promise<void>;
  function request(path = '', key: string | undefined = 'same-key') {
    const response = { status: 0, body: '', writeHead(status: number) { this.status = status; }, end(body: string) { this.body = body; } };
    const pending = handle({ method: 'POST', url: `/v1/workflows/neutral-effect/runs${path}`, headers: { 'idempotency-key': key } }, response);
    return { pending, response };
  }
  return { owner, runNoWait, auth, authorize, logs, reserve, persist, reservation, persistence, environment, request, hold: () => { held = true; } };
}
it.each(['', '/recover'])('refuses %s before reservation and permits a retry with the same key after resume', async path => {
  const f = fixture(); await f.owner.fenceRoots(); const refused = f.request(path); await refused.pending;
  expect(refused.response.status).toBe(503); expect(JSON.parse(refused.response.body)).toEqual({ error: 'workflow-gateway-not-admitting' });
  expect(f.reserve).not.toHaveBeenCalled(); expect(f.runNoWait).not.toHaveBeenCalled(); expect(f.logs).not.toHaveBeenCalled();
  f.owner.resumeRoots(); const accepted = f.request(path); await accepted.pending;
  expect(accepted.response.status).toBe(202); expect(f.reserve).toHaveBeenCalledOnce(); expect(f.persist).toHaveBeenCalledOnce(); expect(f.runNoWait).toHaveBeenCalledOnce();
  expect(f.owner.acceptedRoots().entries[0]).toMatchObject({ phase: 'identified', runId: id }); await f.owner.closeDispatch();
});
it.each(['', '/recover'])('joins an accepted %s across reservation, root dispatch and persistence without stranding it', async path => {
  const f = fixture(); f.hold(); const accepted = f.request(path); await vi.waitFor(() => expect(f.reserve).toHaveBeenCalledOnce());
  let joined = false; const fence = f.owner.fenceRoots().then(() => { joined = true; });
  const refused = f.request(path); await refused.pending; expect(refused.response.status).toBe(503); expect(f.reserve).toHaveBeenCalledOnce(); expect(f.runNoWait).not.toHaveBeenCalled();
  f.reservation.resolve(); await vi.waitFor(() => expect(f.persist).toHaveBeenCalledOnce()); expect(joined).toBe(false); expect(f.runNoWait).toHaveBeenCalledOnce();
  f.persistence.resolve(); await accepted.pending; await fence; expect(accepted.response.status).toBe(202); expect(joined).toBe(true); await f.owner.closeDispatch();
});
it('keeps authentication, authorization, idempotency and read-only lookup behavior while fenced', async () => {
  const f = fixture(); await f.owner.fenceRoots();
  f.auth.mockRejectedValueOnce(new Error('unauthorized')); const unauthenticated = f.request(); await unauthenticated.pending; expect(unauthenticated.response.status).toBe(401);
  f.authorize.mockResolvedValueOnce(false); const forbidden = f.request(); await forbidden.pending; expect(forbidden.response.status).toBe(403);
  const missingKey = f.request('', ''); await missingKey.pending; expect(missingKey.response.status).toBe(400);
  const lookup = f.request('/lookup'); await lookup.pending; expect(lookup.response.status).toBe(200); expect(JSON.parse(lookup.response.body)).toEqual({ state: 'unobserved' });
  expect(f.reserve).not.toHaveBeenCalled(); expect(f.runNoWait).not.toHaveBeenCalled(); await f.owner.closeDispatch();
});
it('does not make an SDK error with the same text retryable', async () => {
  const f = fixture(); f.runNoWait.mockRejectedValueOnce(new Error('LOCAL_DEV_WORKFLOW_DISPATCH_FENCED'));
  const failed = f.request(); await failed.pending; expect(failed.response.status).toBe(400); expect(f.reserve).toHaveBeenCalledOnce(); expect(f.persist).not.toHaveBeenCalled(); expect(f.logs).toHaveBeenCalledOnce();
  await f.owner.closeDispatch(); expect(f.owner.acceptedRoots().entries[0]).toMatchObject({ phase: 'dispatch-unconfirmed' });
});
it('checks the gate again after slow authorization before any admission reservation', async () => {
  const f = fixture(), authorization = deferred(); f.authorize.mockImplementationOnce(async () => { await authorization.promise; return true; });
  const request = f.request(); await vi.waitFor(() => expect(f.authorize).toHaveBeenCalledOnce()); await f.owner.fenceRoots(); authorization.resolve(); await request.pending;
  expect(request.response.status).toBe(503); expect(f.reserve).not.toHaveBeenCalled(); expect(f.runNoWait).not.toHaveBeenCalled(); await f.owner.closeDispatch();
});
