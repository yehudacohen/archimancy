# Web search

`@archimancy/web-search` is a small provider-neutral capability for bounded,
server-side retrieval. It deliberately does not own research policy, evidence
records, source trust, disclosure, citation, or accounting. Those remain part
of the application domain.

```ts
import { WebSearch } from '@archimancy/web-search';

const ResearchSearch = WebSearch.named('research');
const webSearch = application.inject(ResearchSearch);

export async function findPublicSources(query: string, requestId: string) {
  return webSearch.search({
    admissionId: `${requestId}:web-search`,
    idempotencyKey: `${requestId}:web-search`,
    query,
    limit: 8,
    safeSearch: 'moderate',
    timeoutMs: 10_000,
  });
}
```

Profiles select implementations without changing that handler:

```ts
import { LocalWebSearch } from '@archimancy/web-search';
import { SearxngWebSearch } from '@archimancy/web-search-searxng';

deployment
  .provide(ResearchSearch)
  .starter(() => LocalWebSearch.deterministic())
  .developer(() => SearxngWebSearch.managed({
    name: 'research-search',
    namespace: 'research-search-system',
    secretKeyRef: { name: 'research-search-secret', key: 'secret_key' },
  }))
  .dedicated(() => SearxngWebSearch.managed({
    name: 'research-search',
    namespace: 'research-search-system',
    secretKeyRef: { name: 'research-search-secret', key: 'secret_key' },
    replicas: 3,
  }))
  .external(() => SearxngWebSearch.external({
    endpoint: 'https://search.example.com',
  }))
  .exhaustive();
```

The managed adapter contributes TypeKro's maintained `searxngBootstrap`
composition. The deployment graph contains only the Secret name and key;
plaintext secret material is never embedded in the application graph.

Set `engineNames: ['duckduckgo', 'brave']` in `SearxngWebSearch.managed` or
Agentic Start's managed `providers.webSearch` to retain only those named
built-in engines. Use the exact names from the selected SearXNG image. Their
individual defaults, including disabled status, still apply. Omit the field to
use the image's normal engine set. A typed installation can declare the optional
field as `'engineNames?': 'string[]'` and pass its installation reference. The
compiler validates the resolved list while planning the selected installation.
The same reference-only Secret, limiter configuration and JSON response format
apply. If you also set `redisUrl`,
provide a concrete URL or an installation input that resolves to one during
deployment planning. The settings file is loaded when SearXNG starts. Existing
pods need a rollout to pick up changes to this file.

## Dispatch and accounting boundaries

The SearXNG adapter reports transport-local observations separately from durable
research and accounting. Its success `receipt.dispatch` has `state:
'response-received'`, `deduplication: 'unsupported'`, `usage: 'unknown'` and
`cost: 'unknown'`. Echoed admission and idempotency IDs correlate the request;
SearXNG does not deduplicate them. Repeating a request can issue another search.

The public `ApplicationWebSearchFailure` from `@archimancy/web-search/contracts`
has code `ARCHIMANCY_WEB_SEARCH_FAILURE` and a bounded reason (`invalid-request`,
`transport`, `response` or `deadline`). Invalid request validation reports
`not-dispatched`; every failure after a transport attempt reports `unknown`,
including HTTP errors, lost responses, deadlines and rejected response bodies.
Raw transport errors, causes and payloads are withheld. Configuration errors
can reject adapter construction before a request exists.
Symbolic managed endpoints remain inert during authoring; concrete URL validation
runs at invocation before transport, against the originally captured endpoint.

These observations are not authenticated or retained provider accounting
receipts. An interrupted process may retain no observation at all. Consumers
must retain their original issue admission, avoid automatic replay when dispatch
is unknown, and preserve unknown usage/cost until qualified evidence supports
reconciliation. A timeout does not establish provider cancellation or zero cost.
Current authority, durable accounting integration and canonical provider-private
runtime construction require their own qualification.
