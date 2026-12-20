// typecast-file-boundary: the optional Hatchet adapter is loaded by computed specifier, and an injected global resolver returns the runtime it was installed for.
// Portable workflow runtime registry: no Node built-ins, so a WASM operator bundle that starts a
// workflow through the generated gateway binding can import it. './workflow-runtime.js' re-exports
// everything here; the module state below therefore stays single.
import type { ApplicationTelemetryEnvelopeV1 } from '@archimancy/core';
import { applicationBundledRuntimeAdapter } from './application-bundled-runtime-adapters.js';
import { applicationProviderSelectionFor } from './application-provider-selection.js';
import type { ApplicationWorkflowEngineProvider } from './application-providers.js';
import type { ApplicationWorkflowInvocationMetadata, ApplicationWorkflowRuntime } from './workflow-runtime.js';

/** Framework-only canonical producer carrier persisted with durable workflow admission. */
export const applicationWorkflowTelemetryMetadata = Symbol.for(
  '@archimancy/workflow-telemetry',
);

/** @internal Attaches one validated framework carrier without widening authored metadata. */
export function withApplicationWorkflowTelemetry(
  metadata: ApplicationWorkflowInvocationMetadata | undefined,
  telemetry: ApplicationTelemetryEnvelopeV1,
): ApplicationWorkflowInvocationMetadata {
  return Object.freeze({
    ...(metadata ?? {}),
    [applicationWorkflowTelemetryMetadata]: telemetry,
  });
}

export type ApplicationWorkflowRuntimeFactory = (provider: ApplicationWorkflowEngineProvider) => Promise<ApplicationWorkflowRuntime>;

let workflowRuntimeFactory: ApplicationWorkflowRuntimeFactory = async (provider) => {
  // Composition evaluation bundles the application graph, and a literal
  // dynamic import makes esbuild eagerly include optional adapters even for
  // applications with no workflows. A generated runtime bundles only the
  // selected implementation's declared adapter.
  // static-import-exception: computed provider import preserves that runtime-only boundary.
  const importProvider = (specifier: string) => import(specifier);
  if (provider.kind === 'hatchet') {
    const adapter = '@archimancy/runtime-hatchet';
    const runtime = await (applicationBundledRuntimeAdapter(adapter) ?? importProvider(adapter)) as typeof import('@archimancy/runtime-hatchet');
    const resolved = runtimeEngineProvider(provider);
    if (resolved.kind !== 'hatchet') throw new Error(`Unsupported WorkflowEngine provider ${String(resolved.kind)}.`);
    return runtime.createHatchetWorkflowRuntime(resolved);
  }
  if (provider.kind === 'rivet-workflows') {
    const adapter = '@archimancy/runtime-rivet/workflow-runtime';
    const loaded: unknown = await (applicationBundledRuntimeAdapter(adapter) ?? importProvider(adapter));
    const factory = loaded && typeof loaded === 'object' ? Reflect.get(loaded, 'createRivetWorkflowRuntimeFromEnvironment') : undefined;
    if (typeof factory !== 'function') {
      throw new Error('Rivet workflow runtime adapter does not expose createRivetWorkflowRuntimeFromEnvironment().');
    }
    const resolved = runtimeEngineProvider(provider);
    return factory(resolved);
  }
  throw new Error(`Unsupported WorkflowEngine provider ${String(Reflect.get(provider, 'kind'))}.`);
};
/**
 * An engine selected across installation profiles holds deployment-time
 * expressions (evaluated by the installer, keyed by its own selector) where its
 * cases differ. Those are not runtime values: a running workload connects with
 * the engine coordinates its runtime was issued, so such fields are omitted and
 * the adapter reads the issued connection instead.
 */
function runtimeEngineProvider(provider: ApplicationWorkflowEngineProvider): ApplicationWorkflowEngineProvider {
  if (!applicationProviderSelectionFor(provider)) return provider;
  const deploymentExpression = (value: unknown) => Boolean(value) && typeof value === 'object'
    && (Reflect.get(Object(value), Symbol.for('TypeKro.KubernetesRef')) === true || typeof Reflect.get(Object(value), 'expression') === 'string');
  // typecast: the remaining fields are the provider's own runtime values.
  return Object.fromEntries(Object.entries(provider).filter(([, value]) => !deploymentExpression(value))) as unknown as ApplicationWorkflowEngineProvider;
}
const workflowRuntimeResolvers: Array<() => ApplicationWorkflowRuntime | undefined> = [];

export function applicationWorkflowRuntime(
  provider: ApplicationWorkflowEngineProvider,
  options: { readonly requireManagedAdmission?: boolean } = {},
): Promise<ApplicationWorkflowRuntime> {
  for (let index = workflowRuntimeResolvers.length - 1; index >= 0; index -= 1) {
    const runtime = workflowRuntimeResolvers[index]?.();
    if (runtime) return Promise.resolve(runtime);
  }
  const injected = Reflect.get(
    globalThis,
    Symbol.for('archimancy.workflowRuntimeResolver'),
  );
  if (typeof injected === 'function') {
    const runtime = injected();
    if (runtime) return Promise.resolve(runtime as ApplicationWorkflowRuntime);
  }
  if (options.requireManagedAdmission) {
    return Promise.reject(new Error(
      'WORKFLOW_MANAGED_ADMISSION_REQUIRED: classified workflow invocation requires an admitted runtime; provider credentials alone do not authorize the caller.',
    ));
  }
  return workflowRuntimeFactory(provider);
}

/** Installs an execution-scoped workflow runtime resolver for generated durable workers. */
export function installApplicationWorkflowRuntimeResolver(
  resolver: () => ApplicationWorkflowRuntime | undefined,
): () => void {
  workflowRuntimeResolvers.push(resolver);
  return () => {
    const index = workflowRuntimeResolvers.lastIndexOf(resolver);
    if (index >= 0) workflowRuntimeResolvers.splice(index, 1);
  };
}

/** Testing/integration seam; production applications use the selected WorkflowEngine provider. */
export function setApplicationWorkflowRuntimeFactory(factory: ApplicationWorkflowRuntimeFactory): () => void {
  const previous = workflowRuntimeFactory;
  workflowRuntimeFactory = factory;
  return () => {
    workflowRuntimeFactory = previous;
  };
}
