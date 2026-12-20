import { typeKro } from '@archimancy/typekro-adapter';

export type * from '@archimancy/typekro-adapter';
export * from '@archimancy/typekro-adapter';
export { typeKro } from '@archimancy/typekro-adapter';
export { cel } from 'typekro';

export const kubernetesComposition = typeKro.kubernetesComposition;
export const listenerOperator = typeKro.listenerOperator;
export const resource = typeKro.resource;
export const resources = typeKro.resources;
export const resolveOperatorInstalls = typeKro.resolveOperatorInstalls;
export const composition = typeKro.composition;
export const asComposition = typeKro.asComposition;
export const graphAdapter = typeKro.graphAdapter;
export const createGraphAdapter = typeKro.createGraphAdapter;
export const inferRbac = typeKro.inferRbac;
export const permissions = typeKro.permissions;
export const operationTarget = typeKro.operationTarget;
export const toOperationTarget = typeKro.toOperationTarget;
export const targetFactory = typeKro.targetFactory;
export const asOperationTargetFactory = typeKro.asOperationTargetFactory;
