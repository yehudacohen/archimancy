import type { OperatorDefinition, Result } from '@archimancy/core';
import type { CompileResult } from '../interfaces.js';


export interface EntrypointExports {
  readonly sourceBundleDigest?: string;
  readonly operators: readonly OperatorDefinition[];
  readonly typeKroCompositions: readonly TypeKroCompositionExport[];
  readonly applicationOperations: readonly EntrypointApplicationOperationExport[];
  readonly applicationModels: readonly EntrypointApplicationModelExport[];
  readonly applicationSignals: readonly EntrypointApplicationSignalExport[];
  readonly applicationAgents: readonly EntrypointApplicationAgentExport[];
  readonly applicationObjectStores: readonly EntrypointApplicationObjectStoreExport[];
  readonly applicationDurables: readonly EntrypointApplicationDurableExport[];
  readonly applicationSchedules: readonly EntrypointApplicationScheduleExport[];
  readonly applicationFeeds: readonly { readonly name: string; readonly graphNode: import('@archimancy/core').ApplicationFeedNode }[];
  readonly applicationLakehousePublications: readonly EntrypointApplicationLakehousePublicationExport[];
  readonly applicationActors: readonly EntrypointApplicationActorExport[];
}

export interface EntrypointApplicationOperationExport {
  readonly name: string;
  readonly operationId: string;
}

export interface EntrypointApplicationModelExport {
  readonly name: string;
  readonly modelName: string;
}

export interface EntrypointApplicationSignalExport {
  readonly name: string;
  readonly signalId: string;
}

export interface EntrypointApplicationAgentExport {
  readonly name: string;
  readonly agentName: string;
}

export interface EntrypointApplicationObjectStoreExport {
  readonly name: string;
  readonly objectStoreName: string;
}

export interface EntrypointApplicationDurableExport {
  readonly name: string;
  readonly kind: 'workflow' | 'task' | 'job';
  readonly id: string;
}

export interface EntrypointApplicationScheduleExport {
  readonly name: string;
  readonly id: string;
  readonly graphNode: import('@archimancy/core').ApplicationScheduleNode;
}

export interface EntrypointApplicationLakehousePublicationExport {
  readonly name: string;
  readonly graphNode: import('@archimancy/core').ApplicationLakehousePublicationNode;
}

export interface EntrypointApplicationActorExport {
  readonly name: string;
  readonly actorId: string;
}

export interface TypeKroCompositionExport {
  readonly name?: string;
  readonly operatorInstalls: readonly { readonly operatorName: string; readonly operator?: unknown }[];
  resolveOperatorInstalls(options: { readonly manifests: readonly CompileResult[] }): Result<unknown>;
}
