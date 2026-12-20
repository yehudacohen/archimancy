import { ApplicationRequestError } from '@archimancy/core';
import type { ApplicationSourceRetrieverProvider, ApplicationWebSearchProvider } from './contracts.js';
import { bindApplicationSourceRetrieverRuntime, bindApplicationWebSearchProviderRuntime } from './runtime-contract.js';

/** @internal The declared refusals shared by the disabled providers and their managed runtimes. */
export function webSearchUnavailable(): ApplicationRequestError {
  return new ApplicationRequestError(409, 'web_search_unavailable');
}

/** @internal */
export function sourceRetrievalUnavailable(): ApplicationRequestError {
  return new ApplicationRequestError(409, 'source_retrieval_unavailable');
}

/**
 * A deployment that provisions no web search can serve its other features.
 * Every search is refused with 409 `web_search_unavailable`; it needs no
 * network, credential or deployment resource.
 */
export const disabledWebSearchProvider: ApplicationWebSearchProvider = Object.freeze(
  bindApplicationWebSearchProviderRuntime<ApplicationWebSearchProvider>({
    provider: 'disabled',
    kind: 'disabled',
    mode: 'live',
    async search() {
      throw webSearchUnavailable();
    },
  }, { env: { ARCHIMANCY_WEB_SEARCH_KIND: 'disabled' } }),
);

/**
 * A deployment that permits no source retrieval can serve its other features.
 * Every retrieval is refused with 409 `source_retrieval_unavailable`.
 */
export const disabledSourceRetriever: ApplicationSourceRetrieverProvider = Object.freeze(
  bindApplicationSourceRetrieverRuntime<ApplicationSourceRetrieverProvider>({
    provider: 'disabled',
    kind: 'disabled',
    mode: 'live',
    async retrieve() {
      throw sourceRetrievalUnavailable();
    },
  }, { env: { ARCHIMANCY_SOURCE_RETRIEVER_KIND: 'disabled' } }),
);
