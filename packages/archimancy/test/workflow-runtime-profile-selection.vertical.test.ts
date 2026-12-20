import { afterEach, expect, it, vi } from 'vitest';

const created = vi.hoisted((): unknown[] => []);
// The selected engine's runtime adapter, as a generated runtime bundles it.
vi.mock('../src/application-bundled-runtime-adapters.js', () => ({
  applicationBundledRuntimeAdapter: () => Promise.resolve({
    createHatchetWorkflowRuntime: (provider: unknown) => { created.push(provider); return { run: async () => ({}) }; },
  }),
}));

import { applicationProviderSelectionMetadata } from '../src/application-provider-selection.js';
import { applicationWorkflowRuntime } from '../src/workflow-runtime-registry.js';

afterEach(() => { created.length = 0; });

/** An engine selected across installation profiles: differing fields are installer expressions, not values. */
function selectedEngine() {
  const starter = { kind: 'hatchet', name: 'neutral-workflows', hostPort: 'engine.neutral.svc:7070', apiUrl: 'http://engine-api.neutral.svc:8080' } as const;
  const dedicated = { kind: 'hatchet', name: 'neutral-workflows', hostPort: 'engine.dedicated.svc:7070', apiUrl: 'http://engine-api.dedicated.svc:8080' } as const;
  const selection = { kind: 'application-provider-selection', selector: 'schema.spec.profile', cases: { dedicated }, default: starter } as const;
  const merged = { kind: 'hatchet', name: 'neutral-workflows',
    hostPort: { expression: 'schema.spec.profile == "dedicated" ? "engine.dedicated.svc:7070" : "engine.neutral.svc:7070"' },
    apiUrl: { expression: 'schema.spec.profile == "dedicated" ? "http://engine-api.dedicated.svc:8080" : "http://engine-api.neutral.svc:8080"' } };
  Object.defineProperty(merged, applicationProviderSelectionMetadata, { value: selection });
  // typecast: the merged selection shape is what the provider catalog hands the workflow runtime.
  return merged as never;
}

it('starts a profile-selected engine on its issued connection, never an installer expression', async () => {
  await applicationWorkflowRuntime(selectedEngine());
  expect(created).toEqual([{ kind: 'hatchet', name: 'neutral-workflows' }]);
});

it('keeps an engine with runtime values as given', async () => {
  const engine = { kind: 'hatchet', hostPort: '127.0.0.1:7077', apiUrl: 'http://127.0.0.1:8888' } as const;
  await applicationWorkflowRuntime(engine);
  expect(created).toEqual([engine]);
});
