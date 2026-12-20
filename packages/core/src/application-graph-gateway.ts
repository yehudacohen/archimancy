import type {
  ApplicationGraphNodeRef,
  ApplicationMessageContractSchema,
  ApplicationResourceRef,
} from './application-graph.js';
import type { SourceLocation } from './common.js';

export interface ApplicationHandlerDependencies {
  readonly source: string;
  /** @internal Lexical alias for the query's declared database, never an authority grant. */
  readonly queryDatabaseCapture?: { readonly identifier: string; readonly name: string; readonly bindings: readonly string[] };
  readonly queryDatabaseModuleCapture?: { readonly name: string; readonly local: string; readonly imported: string; readonly specifier: string };
  /** Executable helper declarations used for callback capability analysis. */
  readonly analysisSource?: string;
  readonly resolveDir: string;
  /** @internal Exact pure dependency-resolution input key; never an authority grant. */
  readonly preparationKey?: string;
  /** @internal Ordered pure resolver inputs, independently re-proven before replay. */
  readonly preparationInput?: {
    readonly bindingNames: readonly string[];
    readonly providerNodeIds: readonly string[];
  };
}

export interface ApplicationSerializedCallbackContract {
  readonly source: string;
  readonly dependencies?: ApplicationHandlerDependencies;
  readonly location?: SourceLocation;
  readonly unresolved?: readonly string[];
}

/** Declarative Kubernetes snapshot/watch authority for a public query. */
export interface ApplicationKubernetesQueryAuthorityContract {
  readonly kind: 'kubernetes-list-watch';
  readonly invocation?: 'request' | 'model-native';
  readonly model: ApplicationGraphNodeRef;
  readonly resource: ApplicationResourceRef & {
    readonly plural: string;
    readonly scope: 'Namespaced' | 'Cluster';
  };
  readonly namespace?: string;
  readonly namespaceResolver?: ApplicationSerializedCallbackContract;
  readonly labelSelector?: ApplicationSerializedCallbackContract;
  readonly fieldSelector?: ApplicationSerializedCallbackContract;
  readonly filter?: ApplicationSerializedCallbackContract;
  readonly compare?: ApplicationSerializedCallbackContract;
  readonly project: ApplicationSerializedCallbackContract;
  readonly limit?: ApplicationSerializedCallbackContract;
  readonly pageSize: number;
  readonly maxPages: number;
  readonly maxItems: number;
}

export interface ApplicationKubernetesCreateAuthorityContract {
  readonly kind: 'kubernetes-create';
  readonly input: ApplicationMessageContractSchema;
  readonly authorize: ApplicationSerializedCallbackContract;
  readonly place: ApplicationSerializedCallbackContract;
}
