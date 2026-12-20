import type { ApplicationAdmissionContextV1, ApplicationScopeExpression } from '@archimancy/core';


function isAnonymousPrincipal(principal: object): boolean { return Reflect.get(principal, 'kind') === 'anonymous'; }

/** @internal Compiled selected-query read grant; it grants no workflow mutation. */
export interface ApplicationQueryWorkflowReadGrant {
  readonly contract: string;
  readonly application: string;
  readonly queryOperationId: string;
  readonly queryVersion: string;
  readonly catalogRevision: string;
  readonly audience: string;
  readonly target: ApplicationScopeExpression;
}
/** @internal The receiver supplies only a signature-verified run reference. */
export interface ApplicationQueryWorkflowReadReference {
  readonly contract: string;
  readonly caller: string;
  readonly runId: string;
  readonly ownerDigest?: string;
  readonly inputDigest?: string;
}

/** Check the compiled grant and both current authorities before any provider read. */
export async function authorizeApplicationQueryWorkflowObservation(input: {
  readonly method: string;
  readonly grants: readonly ApplicationQueryWorkflowReadGrant[];
  readonly admission: ApplicationAdmissionContextV1;
  readonly reference: ApplicationQueryWorkflowReadReference;
  readonly ownerDigest: string;
  readonly originalCallerContracts: ReadonlySet<string> | undefined;
  readonly authorizeQuery: (grant: ApplicationQueryWorkflowReadGrant) => Promise<boolean>;
  readonly authorizeWorkflow: () => Promise<boolean>;
}): Promise<boolean> {
  if (input.method !== 'GET') return false;
  const { admission, reference } = input;
  const receipt = admission.authorizationReceipt;
  if (isAnonymousPrincipal(admission.principal) || admission.operation.transport !== 'http' || !receipt
    || !reference.ownerDigest || reference.ownerDigest !== input.ownerDigest
    || !reference.inputDigest || !reference.runId
    || !input.originalCallerContracts?.has(reference.contract)
    || receipt.operationId !== admission.operation.id
    || receipt.trustedContextDigest !== admission.trustedContext.digest
    || receipt.authorityRevision !== admission.authorityRevision
    || receipt.principal.id !== admission.principal.id) return false;
  const grants = input.grants.filter(grant => grant.contract === reference.contract
    && grant.application === receipt.application
    && grant.queryOperationId === receipt.operationId
    && grant.queryVersion === receipt.operationVersion
    && grant.catalogRevision === receipt.catalogRevision
    && grant.audience === receipt.audience && receipt.transport === 'http');
  if (grants.length !== 1) return false;
  // typecast: the preceding check requires exactly one grant.
  if (!await input.authorizeQuery(grants[0]!)) return false;
  return input.authorizeWorkflow();
}
