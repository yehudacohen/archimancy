// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import type { ApplicationAuthorizationReceipt } from '@archimancy/core';
import { createApplicationRequestAdmissionContextV1, withApplicationAdmissionExecutionV1 } from '@archimancy/core';
import { expect, it, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { authorizeApplicationQueryWorkflowObservation, type ApplicationQueryWorkflowReadGrant } from '../src/workflow-query-observation-authority.js';

function fixture() {
  const queryOperationId = 'archimancy://queries/neutral.status/snapshot';
  const base = createApplicationRequestAdmissionContextV1({ admission: { principal: testApplicationPrincipal('reader'), trustedContext: {} },
    operation: { id: queryOperationId, transport: 'http' }, correlationId: 'read-observation' });
  const grant: ApplicationQueryWorkflowReadGrant = { contract: 'neutral.run.v1', application: 'test', queryOperationId: base.operation.id,
    queryVersion: 'v1', catalogRevision: 'catalog-test-v1', audience: 'gateway.neutral', target: { kind: 'all' } };
  const receipt: ApplicationAuthorizationReceipt = { apiVersion: 'archimancy.authorizationReceipt/v1alpha1', id: 'receipt-neutral', application: grant.application,
    operationId: queryOperationId, operationVersion: grant.queryVersion, catalogRevision: grant.catalogRevision,
    authorityRevision: base.authorityRevision, principal: base.principal, trustedContextDigest: base.trustedContext.digest,
    matchedPermissionIds: [], matchedGrantIds: [], inputDigest: 'sha256:' + 'a'.repeat(64), target: grant.target, scopeEvidence: [grant.target],
    audience: grant.audience, transport: 'http', admittedAt: new Date().toISOString() };
  const admission = withApplicationAdmissionExecutionV1(base, { authorizationReceipt: receipt });
  const reference = { contract: grant.contract, caller: 'system:serviceaccount:neutral:writer', runId: 'neutral-run',
    inputDigest: 'sha256:' + 'b'.repeat(64), ownerDigest: 'sha256:' + 'c'.repeat(64) };
  return { method: 'GET', grants: [grant], admission, reference, ownerDigest: reference.ownerDigest,
    originalCallerContracts: new Set([grant.contract]), authorizeQuery: vi.fn(async () => true), authorizeWorkflow: vi.fn(async () => true) };
}
it('authorizes a distinct query reader only after its exact compiled grant and both current authorities', async () => {
  const f = fixture(); expect(await authorizeApplicationQueryWorkflowObservation(f)).toBe(true);
  expect(f.authorizeQuery).toHaveBeenCalledWith(f.grants[0]); expect(f.authorizeWorkflow).toHaveBeenCalledOnce();
  expect(f.admission.authorizationReceipt?.inputDigest).not.toBe(f.reference.inputDigest);
});
it.each(['POST','DELETE','PUT','PATCH'])('never grants %s to a query reader', async method => {
  const f = fixture(); expect(await authorizeApplicationQueryWorkflowObservation({ ...f, method })).toBe(false);
  expect(f.authorizeQuery).not.toHaveBeenCalled(); expect(f.authorizeWorkflow).not.toHaveBeenCalled();
});
it.each(['contract','application','queryOperationId','queryVersion','catalogRevision','audience'] as const)('refuses a foreign %s grant before authority/provider access', async key => {
  const f = fixture(); expect(await authorizeApplicationQueryWorkflowObservation({ ...f, grants: [{ ...f.grants[0]!, [key]: 'foreign' }] })).toBe(false);
  expect(f.authorizeQuery).not.toHaveBeenCalled(); expect(f.authorizeWorkflow).not.toHaveBeenCalled();
});
it('refuses cross-owner references, missing original caller, missing receipt and duplicate grants', async () => {
  const f = fixture();
  const { authorizationReceipt: _receipt, ...withoutReceipt } = f.admission;
  for (const candidate of [{ ...f, ownerDigest: 'foreign' }, { ...f, originalCallerContracts: undefined },
    { ...f, admission: withoutReceipt }, { ...f, grants: [...f.grants, ...f.grants] }]) {
    expect(await authorizeApplicationQueryWorkflowObservation(candidate)).toBe(false);
  }
  expect(f.authorizeQuery).not.toHaveBeenCalled(); expect(f.authorizeWorkflow).not.toHaveBeenCalled();
});
it('checks current query revocation before workflow authority and honors workflow revocation', async () => {
  const query = fixture(); query.authorizeQuery.mockResolvedValue(false);
  expect(await authorizeApplicationQueryWorkflowObservation(query)).toBe(false); expect(query.authorizeWorkflow).not.toHaveBeenCalled();
  const workflow = fixture(); workflow.authorizeWorkflow.mockResolvedValue(false);
  expect(await authorizeApplicationQueryWorkflowObservation(workflow)).toBe(false);
});
