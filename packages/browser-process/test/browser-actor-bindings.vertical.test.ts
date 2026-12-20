import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, config, createDeterministicApplicationActorRuntime, EventLog, installApplicationActorRuntimeResolver, type } from '@archimancy/archimancy';
import { BrowserEgress, type BrowserEgressProvider, BrowserEngines, type BrowserEngineProvider, browserActor, ProcessActorRuntime } from '@archimancy/browser';
import { localBrowserEngines, localBrowserProcessHost, localPublicBrowserEgress, unselectedBrowserBindings } from '@archimancy/browser-process';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { createLocalProcessActorRuntime } from '@archimancy/runtime/process-actor-runtime-local';
import { afterEach, describe, expect, it, vi } from 'vitest';

const engine = (version: string, opened: string[]): BrowserEngineProvider => ({
  descriptor: { kind: 'fixture', version, artifactDigest: `sha256:${'0'.repeat(64)}`, protocols: ['cdp'], modes: ['dom'] },
  async open({ egress }) {
    opened.push(`${version}@${egress.proxy}`);
    return { useEndpoint: async use => use('ws://127.0.0.1:1/fixture'), close: async () => undefined };
  },
});
const egress = (proxy: string, grants: string[]): BrowserEgressProvider => ({
  scope: 'development',
  async open({ grant }) {
    grants.push(grant.destinations.map(({ hostname, port }) => `${hostname}:${port}`).join(','));
    return { proxy, processPolicy: { kind: 'unenforced', reason: 'development' }, close: async () => undefined };
  },
});

describe('browser actor engine and egress bindings', () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => { await cleanup?.(); cleanup = undefined; });

  it('starts the engines and egress gateway the selected profile provides', async () => {
    const root = await mkdtemp(join(tmpdir(), 'browser-actor-bindings-'));
    const host = createLocalProcessActorRuntime({ root });
    const runtime = createDeterministicApplicationActorRuntime();
    const uninstall = installApplicationActorRuntimeResolver(() => runtime);
    vi.stubEnv('ARCHIMANCY_PROFILE_VARIANT', 'local');
    cleanup = async () => { vi.unstubAllEnvs(); uninstall(); await host.close(); await rm(root, { recursive: true, force: true }); };

    const opened: string[] = [];
    const grants: string[] = [];
    const application = app('browser-bindings', { spec: type({ profile: "'local' | 'external'" }), status: type({}) });
    const capacity = ProcessActorRuntime.named('renderer');
    const engines = BrowserEngines.named('renderer');
    const gateway = BrowserEgress.named('renderer');
    const profile = application.profile(application.installation.spec, 'profile');
    profile.provide(capacity).local(() => host).external(() => host).exhaustive();
    profile.provide(engines).local(() => ({ engines: [engine('local-build', opened)] })).external(() => ({ engines: [engine('external-build', opened)] })).exhaustive();
    profile.provide(gateway).local(() => egress('http://127.0.0.1:9', grants)).external(() => egress('http://127.0.0.1:10', grants)).exhaustive();
    const session = application.include(browserActor('bindings.v1', {
      actor: { key: type('string') }, identity: application.serviceIdentity('renderer'), host: capacity, egress: gateway, engines,
    }));

    const lease = await session('one').connect({
      protocol: 'cdp',
      egress: { policy: 'fixture.v1', expiresAt: Date.now() + 30_000, destinations: [{ hostname: 'pages.example.com', port: 443 }], authorize: () => true },
    });
    try {
      expect(lease.reference.engine).toMatchObject({ kind: 'fixture', version: 'local-build' });
      expect(opened).toEqual(['local-build@http://127.0.0.1:9']);
      expect(grants).toEqual(['pages.example.com:443']);
    } finally {
      await lease.close();
    }
  });

  it('refuses an engine binding without engines', () => {
    expect(BrowserEngines.accepts?.({ engines: [{ open: 1 }] }) ?? false).toBe(false);
    expect(() => browserActor('empty.v1', {
      // typecast: the refusal is raised before identity is read; no identity fixture is needed.
      actor: { key: type('string') }, identity: undefined as never, host: ProcessActorRuntime.named('renderer'),
      egress: egress('http://127.0.0.1:9', []), engines: [],
    })).toThrow(/at least one engine/u);
  });

  it('declares the local host, pinned engines and public egress as profile selections', () => {
    const application = app('browser-declarations', { spec: type({ profile: "'local' | 'external'" }), status: type({}) });
    const profile = application.profile(application.installation.spec, 'profile');
    const none = unselectedBrowserBindings('no-browser');
    profile.provide(ProcessActorRuntime.named('renderer'))
      .local(() => localBrowserProcessHost({ root: config.env.optional('BROWSER_TEST_ROOT') })).external(() => none.host).exhaustive();
    profile.provide(BrowserEngines.named('renderer'))
      .local(() => localBrowserEngines({ chromium: {
        executable: config.env.optional('BROWSER_TEST_CHROMIUM'), version: config.env.optional('BROWSER_TEST_CHROMIUM_VERSION'),
        artifactDigest: config.env.optional('BROWSER_TEST_CHROMIUM_DIGEST'),
      } })).external(() => none.engines).exhaustive();
    profile.provide(BrowserEgress.named('renderer'))
      .local(() => localPublicBrowserEgress({ ports: [443] })).external(() => none.egress).exhaustive();
    expect(() => localBrowserEngines({})).toThrow(/at least one engine/u);
    expect(() => unselectedBrowserBindings('Not A Reason')).toThrow(/short lowercase reason/u);
  });

  it('materializes local and unselected browser capability bindings into deployment graphs', () => {
    const application = app('browser-assembly', { namespace: 'neutral' });
    const host = ProcessActorRuntime.named('renderer');
    const engines = BrowserEngines.named('renderer');
    const gateway = BrowserEgress.named('renderer');
    const none = unselectedBrowserBindings('no-browser');
    application.profile('local', (selected) => {
      selected.provide(EventLog, EventLog.jetStream());
      selected.provide(host, localBrowserProcessHost({ root: config.env.optional('BROWSER_TEST_ROOT') }));
      selected.provide(engines, localBrowserEngines({
        chromium: {
          executable: config.env.optional('BROWSER_TEST_CHROMIUM'),
          version: config.env.optional('BROWSER_TEST_CHROMIUM_VERSION'),
          artifactDigest: config.env.optional('BROWSER_TEST_CHROMIUM_DIGEST'),
        },
      }));
      selected.provide(gateway, localPublicBrowserEgress({ ports: [443] }));
    });
    application.profile('external', (selected) => {
      selected.provide(EventLog, EventLog.jetStream());
      selected.provide(host, none.host);
      selected.provide(engines, none.engines);
      selected.provide(gateway, none.egress);
    });
    application.include(browserActor('assembly.v1', {
      actor: { key: type('string') },
      identity: application.serviceIdentity('renderer'),
      host,
      egress: gateway,
      engines,
    }));

    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected authored application graph.');

    const localSelected = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('local'), { configuration: {} });
    const localProviders = localSelected.nodes
      .filter((node) => node.kind === 'provider')
      .map((node) => [node.interface, node.implementation]);
    expect(localProviders).toEqual(expect.arrayContaining([
      ['ProcessActorRuntime', 'local-browser-process-host'],
      ['BrowserEngines', 'local-browser-engines'],
      ['BrowserEgress', 'local-public-browser-egress'],
    ]));

    const externalSelected = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('external'), { configuration: {} });
    const externalProviders = externalSelected.nodes
      .filter((node) => node.kind === 'provider')
      .map((node) => [node.interface, node.implementation]);
    expect(externalProviders).toEqual(expect.arrayContaining([
      ['ProcessActorRuntime', 'unselected-browser-host'],
      ['BrowserEngines', 'unselected-browser-engines'],
      ['BrowserEgress', 'unselected-browser-egress'],
    ]));
  });
});
