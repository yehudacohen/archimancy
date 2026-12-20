import {
  type ApplicationSourceRetrieverProvider,
  defineApplicationSourceRetrieverImplementation,
} from '@archimancy/web-search';
import { bindApplicationSourceRetrieverRuntime } from '@archimancy/web-search/runtime-contract';
import { createBoundedHttpSourceRetriever } from './runtime.js';
import {
  normalizeBoundedHttpSourceRetrieverOptions,
  type BoundedHttpSourceRetrieverOptions,
} from './policy.js';

export type { BoundedHttpSourceRetrieverOptions } from './policy.js';
export { normalizeBoundedHttpSourceRetrieverOptions } from './policy.js';

export interface BoundedHttpSourceRetrieverProvider extends ApplicationSourceRetrieverProvider {
  readonly kind: 'bounded-http-source-retriever';
  readonly mode: 'live';
  readonly policy: Readonly<Required<BoundedHttpSourceRetrieverOptions>>;
}

export const BoundedHttpSourceRetriever = Object.freeze({
  create(options: BoundedHttpSourceRetrieverOptions = {}) {
    const policy = normalizeBoundedHttpSourceRetrieverOptions(options);
    const implementation: BoundedHttpSourceRetrieverProvider = {
      provider: 'bounded-http',
      kind: 'bounded-http-source-retriever',
      mode: 'live',
      policy,
      retrieve: createBoundedHttpSourceRetriever(policy),
    };
    const bound = Object.freeze(bindApplicationSourceRetrieverRuntime(implementation, {
      env: {
        ARCHIMANCY_SOURCE_RETRIEVER_KIND: 'bounded-http',
        ARCHIMANCY_SOURCE_RETRIEVER_POLICY: JSON.stringify(policy),
      },
    }));
    return defineApplicationSourceRetrieverImplementation({
      provider: { package: '@archimancy/web-retrieval-http', export: 'BoundedHttpSourceRetriever.create', version: '0.1.0' },
      configuration: {
        provider: bound.provider,
        kind: bound.kind,
        mode: bound.mode,
        policy: {
          allowInsecureHttp: policy.allowInsecureHttp,
          allowedPorts: [...policy.allowedPorts],
          maximumRedirects: policy.maximumRedirects,
          timeoutMs: policy.timeoutMs,
          maximumBytes: policy.maximumBytes,
          userAgent: policy.userAgent,
        },
      },
      runtimeAdapter: '@archimancy/web-retrieval-http/runtime',
      readiness: 'archimancy.source-retriever.bounded-http-source-retriever.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.source-retriever.bounded-http-source-retriever.migration/v1alpha1',
      evidence: ['BoundedHttpSourceRetriever.create.conformance'],
      maturity: 'beta',
      value: bound,
    });
  },
});
