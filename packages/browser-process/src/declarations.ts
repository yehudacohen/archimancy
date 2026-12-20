import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ApplicationConfigSourceBinding,
  defineApplicationCapabilityImplementation,
  defineApplicationProviderRuntime,
} from '@archimancy/archimancy';
import { BrowserEgress, type BrowserEgressProvider, BrowserEngines, type BrowserEngineSet, ProcessActorRuntime } from '@archimancy/browser';
import type { ApplicationProcessActorRuntime } from '@archimancy/runtime/process-actor-runtime';
import { createLocalProcessActorRuntime } from '@archimancy/runtime/process-actor-runtime-local';
import { localChromiumBrowserEngine, localMoliBrowserEngine } from './engine.js';
import { createLocalBrowserPublicEgress } from './local-egress.js';

/** Optional settings leave the engine (or the host root) unselected instead of failing the deployment. */
type Configured = ApplicationConfigSourceBinding<string> | ApplicationConfigSourceBinding<string | undefined>;

/** The provider's own implementation guard; every provider defined with `defineApplicationProvider` declares one. */
function implementationGuard<T>(token: { readonly name: string; readonly accepts?: (value: unknown) => value is T }): (value: unknown) => value is T {
  const accepts = token.accepts;
  if (!accepts) throw new Error(`Provider ${token.name} declares no implementation guard.`);
  return accepts;
}

const provider = (exportName: string) => ({ package: '@archimancy/browser-process', export: exportName, version: '0.1.0' });

/**
 * Selects the development process host for browser actors: plain local processes
 * under `root` (a temporary directory when unset), with no isolation or egress enforcement of their own.
 */
export function localBrowserProcessHost(options: { readonly root: Configured }) {
  const configuration = { root: options.root };
  const runtime = defineApplicationProviderRuntime(ProcessActorRuntime, {
    implementation: 'local-browser-process-host',
    configuration,
    validate: implementationGuard(ProcessActorRuntime),
    construct: ({ configuration: selected }): ApplicationProcessActorRuntime =>
      createLocalProcessActorRuntime({ root: selected.root === undefined || selected.root === '' ? join(tmpdir(), 'archimancy-browser-host') : String(selected.root) }),
  });
  return defineApplicationCapabilityImplementation(ProcessActorRuntime, {
    provider: provider('localBrowserProcessHost'),
    configuration: { kind: 'local-browser-process-host' },
    runtimeAdapter: '@archimancy/browser-process',
    readiness: 'browser-process.local-host.ready.v1',
    migration: 'browser-process.local-host.process-local.v1',
    lifecycle: 'application',
    maturity: 'experimental',
    value: runtime,
  });
}

export interface LocalBrowserEngineDeclaration {
  readonly executable: Configured;
  readonly version: Configured;
  readonly artifactDigest: Configured;
}

/**
 * Selects pinned local engine artifacts from configuration; the digest is checked before each start.
 * An engine whose executable is unset is left out, and with none the actor refuses to connect.
 */
export function localBrowserEngines(options: {
  readonly chromium?: LocalBrowserEngineDeclaration;
  readonly moli?: LocalBrowserEngineDeclaration & { readonly optionalResources?: boolean };
}) {
  if (!options.chromium && !options.moli) throw new TypeError('localBrowserEngines needs at least one engine.');
  const configuration: Record<string, Configured> = {};
  for (const [prefix, engine] of [['chromium', options.chromium], ['moli', options.moli]] as const) {
    if (!engine) continue;
    configuration[`${prefix}Executable`] = engine.executable;
    configuration[`${prefix}Version`] = engine.version;
    configuration[`${prefix}Digest`] = engine.artifactDigest;
  }
  const parameters = {
    kind: 'local-browser-engines',
    engines: [...(options.moli ? ['moli'] : []), ...(options.chromium ? ['chromium'] : [])],
    moliOptionalResources: options.moli?.optionalResources === true,
  };
  const runtime = defineApplicationProviderRuntime(BrowserEngines, {
    implementation: 'local-browser-engines',
    configuration,
    parameters,
    validate: implementationGuard(BrowserEngines),
    construct: ({ configuration: selected, parameters: policy }): BrowserEngineSet => {
      const value = (name: string) => {
        const entry = Reflect.get(selected, name);
        return entry === undefined || entry === '' ? undefined : String(entry);
      };
      const artifact = (prefix: 'chromium' | 'moli') => {
        const executable = value(`${prefix}Executable`);
        if (!executable) return undefined;
        return { executable, version: value(`${prefix}Version`) ?? '', artifactDigest: `sha256:${(value(`${prefix}Digest`) ?? '').replace(/^sha256:/u, '')}` } as const;
      };
      const chromium = artifact('chromium');
      const moli = artifact('moli');
      return {
        engines: [
          ...(moli ? [localMoliBrowserEngine(moli, { optionalResources: policy.moliOptionalResources })] : []),
          ...(chromium ? [localChromiumBrowserEngine(chromium)] : []),
        ],
      };
    },
  });
  return defineApplicationCapabilityImplementation(BrowserEngines, {
    provider: provider('localBrowserEngines'),
    configuration: parameters,
    runtimeAdapter: '@archimancy/browser-process',
    readiness: 'browser-process.local-engines.ready.v1',
    migration: 'browser-process.local-engines.process-local.v1',
    lifecycle: 'application',
    maturity: 'experimental',
    value: runtime,
  });
}

/** Selects the development egress gateway for public HTTPS hosts and ports a grant names. */
export function localPublicBrowserEgress(options: { readonly ports?: readonly number[] } = {}) {
  const parameters = { kind: 'local-public-browser-egress', ports: [...(options.ports ?? [443])] };
  const runtime = defineApplicationProviderRuntime(BrowserEgress, {
    implementation: 'local-public-browser-egress',
    parameters,
    validate: implementationGuard(BrowserEgress),
    construct: ({ parameters: selected }): BrowserEgressProvider => createLocalBrowserPublicEgress({ ports: selected.ports }),
  });
  return defineApplicationCapabilityImplementation(BrowserEgress, {
    provider: provider('localPublicBrowserEgress'),
    configuration: parameters,
    runtimeAdapter: '@archimancy/browser-process',
    readiness: 'browser-process.public-egress.ready.v1',
    migration: 'browser-process.public-egress.process-local.v1',
    lifecycle: 'application',
    maturity: 'experimental',
    value: runtime,
  });
}

/**
 * For a deployment that offers no browser: implementations that refuse at use, so a profile can
 * select every browser actor binding without starting anything. `connect` then fails with no engine.
 */
export function unselectedBrowserBindings(reason: string) {
  if (!/^[a-z][a-z0-9-]{0,62}$/u.test(reason)) throw new TypeError('unselectedBrowserBindings needs a short lowercase reason.');
  const parametersFor = (name: string) => ({ kind: name, reason });
  const implementation = (name: string) => ({
    provider: provider('unselectedBrowserBindings'),
    configuration: parametersFor(name),
    runtimeAdapter: '@archimancy/browser-process',
    readiness: `browser-process.${name}.v1`,
    migration: `browser-process.${name}.none.v1`,
    lifecycle: 'application' as const,
    maturity: 'experimental' as const,
  });
  // Each constructor is self-contained: generated runtimes serialize it without this module's closures.
  return {
    host: defineApplicationCapabilityImplementation(ProcessActorRuntime, {
      ...implementation('unselected-browser-host'),
      value: defineApplicationProviderRuntime(ProcessActorRuntime, {
        implementation: 'unselected-browser-host', parameters: parametersFor('unselected-browser-host'), validate: implementationGuard(ProcessActorRuntime),
        construct: ({ parameters: selected }): ApplicationProcessActorRuntime => {
          const refuse = async (): Promise<never> => { throw new Error(`No browser is selected in this deployment (${selected.reason}).`); };
          return {
            provider: 'unselected', kind: 'unselected',
            capabilities: { isolation: 'none', snapshots: [], egressEnforced: false, secretInjection: [] },
            ensure: refuse, endpoint: refuse, exec: refuse, suspend: refuse, release: async () => undefined,
            observe: async () => ({ phase: 'absent', epoch: 0 }), close: async () => undefined,
          };
        },
      }),
    }),
    engines: defineApplicationCapabilityImplementation(BrowserEngines, {
      ...implementation('unselected-browser-engines'),
      value: defineApplicationProviderRuntime(BrowserEngines, {
        implementation: 'unselected-browser-engines', parameters: parametersFor('unselected-browser-engines'), validate: implementationGuard(BrowserEngines),
        construct: (): BrowserEngineSet => ({ engines: [] }),
      }),
    }),
    egress: defineApplicationCapabilityImplementation(BrowserEgress, {
      ...implementation('unselected-browser-egress'),
      value: defineApplicationProviderRuntime(BrowserEgress, {
        implementation: 'unselected-browser-egress', parameters: parametersFor('unselected-browser-egress'), validate: implementationGuard(BrowserEgress),
        construct: ({ parameters: selected }): BrowserEgressProvider => ({
          scope: 'isolated',
          open: async () => { throw new Error(`No browser is selected in this deployment (${selected.reason}).`); },
        }),
      }),
    }),
  };
}
