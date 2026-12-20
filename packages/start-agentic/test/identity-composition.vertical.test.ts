// typecast-file-boundary: negative public-token fixtures alter only the tested capability family.
import { app, ActorRuntime, ApplicationHost, config, Database, defineApplicationProviderRuntime,
  EventLog, IdentityProvider, WorkflowEngine, defineApplicationCapabilityImplementation, type ApplicationCapabilityImplementation,
  type ApplicationIdentityProvider, type ApplicationIdentityAuthenticationResult } from '@archimancy/archimancy';
import { applicationProviderPrivateRuntimeFor } from '@archimancy/archimancy';
import { applicationCapabilityImplementationSource, type ApplicationRequestIdentityEvidence } from '@archimancy/core';
import type { AgenticProfilesOptions } from '@archimancy/start-agentic';
import { expect, it } from 'vitest';
import { AgenticStarter, agenticProfilesWith } from '../src/profiles.js';

const context = { application: 'neutral-browser-composition', namespace: 'neutral-browser-system' };
const options = { identitySchema: '{"type":"object"}', issuer: config.env('NEUTRAL_BROWSER_ISSUER'),
  connection: { publicUrl: config.env('NEUTRAL_BROWSER_PUBLIC'), adminUrl: config.env('NEUTRAL_BROWSER_ADMIN') } };
const Browser = IdentityProvider.named('neutral-browser');
const operations = ['authenticate', 'authenticateOptional', 'handle', 'ready'] as const;

function compose(input: ReturnType<typeof AgenticStarter.identity>) {
  return defineApplicationProviderRuntime(IdentityProvider, {
    implementation: 'neutral-browser-composition',
    providers: { browser: { input, operations } },
    validate: IdentityProvider.accepts!,
    // Declaration only: every test fails if a private constructor is executed.
    construct: async () => { throw new Error('neutral-private-constructor-must-not-run'); },
  });
}

it('preserves inspectable public external browser callbacks and typed environment, with explicit qualification for inline composition', () => {
  const ordinary = AgenticStarter.identity(options, context);
  const qualified = AgenticStarter.identity(options, context, Browser);
  const declared = applicationCapabilityImplementationSource(qualified);
  expect(declared).toMatchObject({ provider: { package: '@archimancy/start-agentic', export: 'AgenticStarter.identity', version: '0.1.0' },
    lifecycle: 'external', runtimeAdapter: '@archimancy/start-agentic/identity-runtime',
    configuration: { kind: 'identity-provider', runtimeEnvironment: {
      ARCHIMANCY_APPLICATION_NAME: context.application,
      ARCHIMANCY_ORY_KRATOS_ISSUER: { kind: 'config', reference: 'NEUTRAL_BROWSER_ISSUER' },
      ARCHIMANCY_ORY_KRATOS_PUBLIC_URL: { kind: 'config', reference: 'NEUTRAL_BROWSER_PUBLIC' },
      ARCHIMANCY_ORY_KRATOS_ADMIN_URL: { kind: 'config', reference: 'NEUTRAL_BROWSER_ADMIN' },
    } } });
  expect(declared?.token).toMatchObject({ kind: 'applicationQualifiedProvider', base: IdentityProvider,
    qualification: { name: Browser.qualification.name, key: Browser.qualification.key } });
  expect(declared?.configurationSources?.map(value => value.reference).sort())
    .toEqual(['NEUTRAL_BROWSER_ADMIN', 'NEUTRAL_BROWSER_ISSUER', 'NEUTRAL_BROWSER_PUBLIC']);
  expect(declared?.configuration).not.toHaveProperty('infrastructure');
  expect(declared?.deploymentContributor).toBeUndefined();
  expect(qualified.infrastructure).toBeUndefined();
  for (const operation of operations) {
    expect(typeof qualified[operation]).toBe('function');
    expect(qualified[operation]).toBe(ordinary[operation]);
  }
  expect(applicationCapabilityImplementationSource(ordinary)?.token).toBe(IdentityProvider);
  expect(() => compose(ordinary)).toThrow('must use a qualified capability token or inspectable qualified implementation');
  const composed = compose(qualified);
  const runtime = applicationProviderPrivateRuntimeFor(composed);
  expect(runtime?.dependencies).toHaveLength(1);
  expect(runtime?.dependencies[0]).toMatchObject({ slot: 'browser', operations });
  expect(runtime?.dependencies[0]?.input).toBe(qualified);
  expect(() => compose({ ...qualified })).toThrow('must use a qualified capability token or inspectable qualified implementation');
});

it('retains the existing top-level identity role, typed settings and one genuine selected database edge through profile wrapping', () => {
  const application = app(context.application);
  const database = Database.postgres.local();
  const browser = AgenticStarter.identity(options, context, Browser).identified('neutral-browser-instance');
  application.include(agenticProfilesWith({ localProviders: {
    database, events: EventLog.jetStream(), workflows: WorkflowEngine.hatchet({ provision: false,
      hostPort: 'workflow.example.test:7070', apiUrl: 'https://workflow.example.test' }),
    identity: browser, host: ApplicationHost.managed({ name: 'neutral-browser-host', namespace: context.namespace }),
  } }));
  const plan = application.implementationPlan('local');
  const identity = plan.implementations.find(value => value.identity.capability.interface === 'IdentityProvider@v1alpha1');
  const selectedDatabase = plan.implementations.find(value => value.identity.provider.export === 'Database.postgres.local');
  if (!identity || !selectedDatabase) throw new Error('Missing actual selected identity/database');
  expect(identity.identity.provider.export).toBe('AgenticStart.localIdentity');
  expect(identity.identity.capability.qualifier).toBeUndefined();
  expect(identity.lifecycle).toBe('external');
  expect(identity.configuration).toEqual(applicationCapabilityImplementationSource(browser)?.configuration);
  expect(identity.configurationSources.map(value => value.reference).sort())
    .toEqual(['NEUTRAL_BROWSER_ADMIN', 'NEUTRAL_BROWSER_ISSUER', 'NEUTRAL_BROWSER_PUBLIC']);
  const dependencies = plan.dependencies.filter(value => value.consumer === identity.id && value.slot === 'database');
  expect(dependencies).toHaveLength(1);
  expect(dependencies[0]?.dependency).toBe(selectedDatabase.id);
  expect(dependencies[0]?.operations).toEqual(['database.read', 'database.write']);
  expect(dependencies[0]?.visibility).toBe('explicitly-provided');
  const identities = plan.implementations.filter(value => value.identity.capability.interface === 'IdentityProvider@v1alpha1');
  expect(identities).toHaveLength(2);
  expect(identities.map(value => value.identity.capability.qualifier ?? 'unqualified').sort()).toEqual(['primary','unqualified']);
  for (const member of identities) {
    expect(plan.bindings.filter(binding => binding.implementation === member.id)).toHaveLength(1);
    expect(member.callbackRuntime).toBeDefined();
  }
});

it('keeps private-constructor and owned Local identity roles on their existing shared declaration', () => {
  const privateIdentity = defineApplicationCapabilityImplementation(IdentityProvider, {
    provider: { package: '@neutral/identity', export: 'privateIdentity', version: '1' }, configuration: { kind: 'neutral-browser-composition' },
    runtimeAdapter: '@archimancy/identity/server', lifecycle: 'external', readiness: 'neutral.identity.ready.v1',
    migration: 'neutral.identity.migration.v1', maturity: 'beta', value: compose(AgenticStarter.identity(options, context, Browser)),
  });
  for (const identity of [privateIdentity,
    AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, context)]) {
    const application = app(context.application);
    application.include(agenticProfilesWith({ localProviders: {
      database: Database.postgres.local(), events: EventLog.jetStream(), identity,
      workflows: WorkflowEngine.hatchet({ provision: false, hostPort: 'workflow.example.test:7070', apiUrl: 'https://workflow.example.test' }),
      host: ApplicationHost.managed({ name: 'neutral-shared-identity-host', namespace: context.namespace }),
    } }));
    const plan = application.implementationPlan('local');
    const roots = plan.implementations.filter(member => member.identity.capability.interface === 'IdentityProvider@v1alpha1'
      && (member.identity.provider.export === 'AgenticStart.localIdentity' || member.privateRuntime !== undefined));
    expect(roots).toHaveLength(1);
    expect(plan.bindings.filter(binding => binding.implementation === roots[0]?.id)).toHaveLength(2);
  }
});

it('preserves owned lifecycle and rejects a qualified token from a different provider family', () => {
  const owned = AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, context, Browser);
  expect(applicationCapabilityImplementationSource(owned)).toMatchObject({ lifecycle: 'retained',
    configuration: { infrastructure: { kind: 'ory', stack: 'platform', provision: true, deletionPolicy: 'retain' } } });
  expect(() => AgenticStarter.identity(options, context, ActorRuntime.named('unrelated') as unknown as typeof Browser))
    .toThrow('qualification requires an IdentityProvider.named');
});

it('accepts genuine evidence providers through every public identity input without manufacturing admission', async () => {
  const evidence: ApplicationRequestIdentityEvidence = {
    kind: 'provider-identity-evidence',
    principal: { id: 'neutral-person', kind: 'human', authenticationMethod: 'provider-session',
      identity: { id: 'neutral-identity', issuer: 'https://identity.example.test', subject: 'neutral-subject', kind: 'human' },
      audience: [context.application],
    },
    trustedContext: { workspaceId: 'neutral-workspace' },
  };
  const evidenceProvider = IdentityProvider.fromEvidence(async () => evidence);
  // An inferred public factory mirrors consumers that pass a complete providers
  // object. The constructor owns qualification/metadata and actual DB wiring.
  const createLocalProviders = () => ({
    database: Database.postgres.local(), events: EventLog.jetStream(),
    workflows: WorkflowEngine.hatchet({ provision: false, hostPort: 'workflow.example.test:7070', apiUrl: 'https://workflow.example.test' }),
    identity: evidenceProvider,
    host: ApplicationHost.managed({ name: 'neutral-identity-type-host', namespace: context.namespace }),
  });
  const profileOptions = {
    localProviders: createLocalProviders(),
    starterIdentity: () => evidenceProvider,
    dedicatedIdentity: () => evidenceProvider,
    developerIdentity: () => evidenceProvider,
    externalIdentity: () => evidenceProvider,
  } satisfies AgenticProfilesOptions;
  expect(agenticProfilesWith(profileOptions)).toBeDefined();
  // Public helper annotations may deliberately expose the full authentication
  // result union even when one constructor's current signature is narrower.
  const browser: ApplicationCapabilityImplementation<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>>
    = AgenticStarter.identity(options, context, Browser);
  const browserOptions = { localProviders: { ...createLocalProviders(), identity: browser } } satisfies AgenticProfilesOptions;
  expect(agenticProfilesWith(browserOptions)).toBeDefined();
  expect(applicationCapabilityImplementationSource(browserOptions.localProviders.identity)?.token)
    .toMatchObject({ kind: 'applicationQualifiedProvider', qualification: { name: Browser.qualification.name } });
  for (const provider of [profileOptions.localProviders.identity, profileOptions.starterIdentity(), profileOptions.dedicatedIdentity(),
    profileOptions.developerIdentity(), profileOptions.externalIdentity()]) {
    expect(provider.authenticationMode).toBe('provider-evidence');
    const raw = await provider.authenticate(new Request('https://application.example.test/'));
    expect(raw).toBe(evidence);
    expect(raw?.kind).toBe('provider-identity-evidence');
    for (const stamp of ['catalogRevision', 'authorityRevision', 'admittedAt', 'trustedContextDigest', 'authorizationReceipt']) {
      expect(raw?.principal).not.toHaveProperty(stamp);
    }
  }
});
