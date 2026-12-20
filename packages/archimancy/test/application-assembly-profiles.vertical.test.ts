// typecast-file-boundary: Adversarial tests intentionally erase one opaque implementation to prove the public profile boundary rejects it.
import { describe, expect, it } from 'vitest';
import {
  app,
  applicationGraphFor,
  ApplicationHost,
  IdentityProvider,
  AWS,
  Certificate,
  config,
  createApplicationAssemblyProfileCatalog,
  ContainerRegistry,
  Database as MaintainedDatabase,
  defineApplicationCapabilityImplementation,
  localProcessMemberReplacement,
  defineApplicationProvider,
  defineApplicationProviderRuntime,
  EventLog,
  FiniteExecutionHost,
  JobResultStore,
  JobRuntime,
  DnsPublication,
  HttpExposure,
  IndexStore,
  KubernetesCluster,
  profileFragment,
  privateProviderOperation,
  ObjectStorage,
  Queue,
  Scheduler as MaintainedScheduler,
  Search as MaintainedSearch,
  secret,
  TransactionalDatabase,
  WorkflowGateway,
} from '../src/index.js';

import { applicationIdentityProviderDatabaseDependency } from '../src/application-providers.js';
import { applicationCapabilityImplementationMetadata } from '../src/application-capability-implementation.js';
import { resolveApplicationProviderRuntimeImplementation } from '../src/application-provider-runtime.js';

interface DatabaseImplementation {
  readonly kind: 'database';
  readonly endpoint: string;
}

interface SchedulerImplementation {
  readonly kind: 'scheduler';
}

interface OperatorImplementation {
  readonly kind: 'operator';
}

interface CallableImplementation {
  readonly kind: 'callable';
  readonly runtimeValue?: string;
  invoke(input: string): Promise<string>;
}

const Database = defineApplicationProvider<DatabaseImplementation>({
  interface: 'ProfileDatabase',
  version: 'v1',
  guarantees: ['transactions'],
  accepts: (value): value is DatabaseImplementation => Boolean(
    value && typeof value === 'object' && Reflect.get(value, 'kind') === 'database',
  ),
});
const Scheduler = defineApplicationProvider<SchedulerImplementation>({
  interface: 'ProfileScheduler',
  version: 'v1',
  guarantees: ['convergence'],
  accepts: (value): value is SchedulerImplementation => Boolean(
    value && typeof value === 'object' && Reflect.get(value, 'kind') === 'scheduler',
  ),
});
const Operator = defineApplicationProvider<OperatorImplementation>({
  interface: 'ProfileOperator',
  version: 'v1',
  guarantees: ['reconciliation'],
  accepts: (value): value is OperatorImplementation => Boolean(
    value && typeof value === 'object' && Reflect.get(value, 'kind') === 'operator',
  ),
});
const Callable = defineApplicationProvider<CallableImplementation>({
  interface: 'ProfileCallable',
  version: 'v1',
  guarantees: ['callable'],
  runtime: {
    operations: {
      invoke: {
        module: '@example/callable/runtime',
        export: 'invokeCallable',
        access: 'none',
      },
    },
    bind(implementation) {
      return {
        env: {
          PROFILE_CALLABLE_MODE: implementation.runtimeValue ?? 'default',
        },
      };
    },
  },
  accepts: (value): value is CallableImplementation => Boolean(
    value && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'callable'
    && typeof Reflect.get(value, 'invoke') === 'function',
  ),
});

function digest(character: string): string {
  return `sha256:${character.repeat(64)}`;
}

function database(endpoint: string) {
  return defineApplicationCapabilityImplementation(Database, {
    provider: { package: '@example/database', export: 'postgres', version: '1.0.0' },
    configurationDigest: digest(endpoint === 'local' ? 'a' : 'b'),
    configurationSources: [{ kind: 'config', reference: 'DATABASE_ENDPOINT', required: true }],
    runtimeAdapter: '@example/database/runtime',
    deploymentContributor: '@example/database/deployment',
    readiness: 'database.connection.v1',
    lifecycle: endpoint === 'local' ? 'application' : 'external',
    migration: 'database.migration.v1',
    evidence: ['database.conformance'],
    maturity: 'beta',
    value: { kind: 'database', endpoint },
  });
}

function scheduler() {
  return defineApplicationCapabilityImplementation(Scheduler, {
    provider: { package: '@example/scheduler', export: 'local', version: '1.0.0' },
    configurationDigest: digest('c'),
    runtimeAdapter: '@example/scheduler/runtime',
    readiness: 'scheduler.ready.v1',
    lifecycle: 'application',
    migration: 'scheduler.migration.v1',
    evidence: ['scheduler.conformance'],
    maturity: 'beta',
    value: { kind: 'scheduler' },
  });
}

describe('application assembly profiles', () => {
  it('snapshots the named Local worker provider reference in the selected profile', () => {
    const application = app('profile-member-slot');
    const provider = { specifier: '@neutral/worker/member-slot', export: 'memberSlotProvider' };
    application.profile('local', profile => {
      profile.provide(WorkflowGateway, WorkflowGateway.local());
      profile.defaults({ memberReplacement: provider });
      profile.defaults({ retention: 'retain' });
    });
    application.profile('production', profile => profile.provide(WorkflowGateway, WorkflowGateway.kubernetes()));
    provider.export = 'other';
    expect(application.implementationPlan('local').profile.memberReplacement).toEqual({
      specifier: '@neutral/worker/member-slot', export: 'memberSlotProvider',
    });
    expect(application.implementationPlan('production').profile).not.toHaveProperty('memberReplacement');
    expect(() => application.profile('invalid', profile => {
      profile.provide(WorkflowGateway, WorkflowGateway.local());
      profile.defaults({ memberReplacement: { specifier: '../worker', export: 'memberSlotProvider' } });
    })).toThrow('requires a package specifier');
  });

  it('selects the stack-side member update resource only with a member slot provider', () => {
    const application = app('profile-member-update');
    const update = { specifier: '@neutral/worker/member-update', export: 'memberUpdateResource' };
    application.profile('local', profile => {
      profile.provide(WorkflowGateway, WorkflowGateway.local());
      profile.defaults({ memberReplacement: { specifier: '@neutral/worker/member-slot', export: 'memberSlotProvider' }, memberUpdate: update });
    });
    expect(application.implementationPlan('local').profile.memberUpdate).toEqual(update);
    expect(() => application.profile('update-only', profile => {
      profile.provide(WorkflowGateway, WorkflowGateway.local());
      profile.defaults({ memberUpdate: update });
    })).toThrow('without a member replacement provider');
  });

  it('opts a Local profile out of in-place member updates with the process replacement provider', () => {
    const application = app('profile-member-opt-out');
    application.profile('local', profile => {
      profile.provide(WorkflowGateway, WorkflowGateway.local());
      profile.defaults({ memberReplacement: localProcessMemberReplacement });
    });
    expect(application.implementationPlan('local').profile.memberReplacement).toEqual({
      specifier: '@archimancy/runtime/member-slot', export: 'applicationProcessMemberSlotProvider',
    });
    expect(application.implementationPlan('local').profile).not.toHaveProperty('memberUpdate');
    expect(() => application.profile('opt-out-with-update', profile => {
      profile.provide(WorkflowGateway, WorkflowGateway.local());
      profile.defaults({ memberReplacement: localProcessMemberReplacement,
        memberUpdate: { specifier: '@neutral/worker/member-update', export: 'memberUpdateResource' } });
    })).toThrow('opts out of in-place member updates');
  });

  it('injects the exact qualified implementation selected by each assembly profile', async () => {
    const application = app('qualified-profile-consumer');
    const Primary = Callable.named('primary');
    const implementation = (runtimeValue: string) => defineApplicationCapabilityImplementation(Callable, {
      provider: { package: '@example/callable', export: 'create', version: '1.0.0' },
      configuration: { kind: 'callable', runtimeValue },
      runtimeAdapter: '@example/callable/runtime',
      readiness: 'callable.ready.v1',
      lifecycle: 'external',
      migration: 'callable.migration.v1',
      evidence: ['callable.conformance'],
      maturity: 'beta',
      value: { kind: 'callable' as const, runtimeValue, async invoke(input: string) { return `${runtimeValue}:${input}`; } },
    });
    application.profile('development', profile => profile.provide(Primary, implementation('development')));
    application.profile('production', profile => profile.provide(Primary, implementation('production')));

    const injected = application.inject(Primary);
    expect(injected.qualification).toBe(Primary.qualification);
    expect(injected.profile).toMatchObject({
      apiVersion: 'archimancy.assemblyProviderSelection/v1alpha1',
      descriptor: { variants: ['development', 'production'] },
      qualification: Primary.qualification,
    });
    expect(await resolveApplicationProviderRuntimeImplementation(injected, {
      ARCHIMANCY_PROFILE_VARIANT: 'development',
    }).invoke('value')).toBe('development:value');
    expect(await resolveApplicationProviderRuntimeImplementation(injected, {
      ARCHIMANCY_PROFILE_VARIANT: 'production',
    }).invoke('value')).toBe('production:value');
    expect(() => resolveApplicationProviderRuntimeImplementation(injected, {})).toThrow(/requires ARCHIMANCY_PROFILE_VARIANT/u);
  });

  it('injects only the assembly profiles that bind a qualified capability', () => {
    const application = app('incomplete-qualified-profile');
    const Primary = Callable.named('primary');
    const callable = defineApplicationCapabilityImplementation(Callable, {
      provider: { package: '@example/callable', export: 'create', version: '1.0.0' },
      configuration: { kind: 'callable' },
      runtimeAdapter: '@example/callable/runtime',
      readiness: 'callable.ready.v1',
      lifecycle: 'external',
      migration: 'callable.migration.v1',
      evidence: ['callable.conformance'],
      maturity: 'beta',
      value: { kind: 'callable' as const, async invoke(input: string) { return input; } },
    });
    application.profile('development', profile => profile.provide(Primary, callable));
    application.profile('production', profile => profile.provide(Scheduler, scheduler()));

    const injected = application.inject(Primary);
    expect(injected.profile).toMatchObject({ descriptor: { variants: ['development'] } });
    expect(application.implementationPlan('development').bindings.some(binding =>
      binding.id === 'binding:ProfileCallable@v1:primary')).toBe(true);
    expect(application.implementationPlan('production').bindings.some(binding =>
      binding.id === 'binding:ProfileCallable@v1:primary')).toBe(false);
    expect(() => resolveApplicationProviderRuntimeImplementation(injected, {
      ARCHIMANCY_PROFILE_VARIANT: 'production',
    })).toThrow();
  });

  it('rejects an unconditional qualification that competes with assembly-profile injection', () => {
    const Primary = Database.named('primary');
    const before = app('duplicate-before-inject');
    before.profile('development', profile => profile.provide(Primary, database('development')));
    before.provide(Primary, database('base'));
    expect(() => before.inject(Primary)).toThrow(/unconditional binding/u);

    const after = app('duplicate-after-inject');
    after.profile('development', profile => profile.provide(Primary, database('development')));
    after.inject(Primary);
    expect(() => after.provide(Primary, database('base'))).toThrow(/unconditionally after assembly-profile injection/u);
  });

  it('retains selected private-runtime provenance on an injected assembly binding', () => {
    const application = app('private-profile-consumer');
    const isCallable = (value: unknown): value is CallableImplementation => Boolean(
      value && typeof value === 'object' && Reflect.get(value, 'kind') === 'callable',
    );
    const Private = defineApplicationProvider<CallableImplementation>({
      interface: 'PrivateProfileCallable', version: 'v1',
      accepts: isCallable,
    }).named('primary');
    const implementation = () => defineApplicationCapabilityImplementation(Private, {
      provider: { package: '@example/private-callable', export: 'create', version: '1.0.0' },
      configuration: { kind: 'callable' }, runtimeAdapter: '@example/private-callable/runtime',
      readiness: 'private-callable.ready.v1', lifecycle: 'external',
      migration: 'private-callable.migration.v1', evidence: ['private-callable.conformance'], maturity: 'beta',
      value: defineApplicationProviderRuntime(Private, {
        implementation: 'callable',
        validate: isCallable,
        construct: async () => ({ kind: 'callable' as const, async invoke(input: string) { return input; } }),
      }),
    });
    application.profile('development', profile => profile.provide(Private, implementation()));
    application.profile('production', profile => profile.provide(Private, implementation()));

    const binding = application.inject(Private);
    expect(binding.profile.branches).toEqual([
      expect.objectContaining({ variant: 'development', privateRuntime: expect.objectContaining({
        apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'callable',
      }) }),
      expect.objectContaining({ variant: 'production', privateRuntime: expect.objectContaining({
        apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'callable',
      }) }),
    ]);
    // The authoring placeholder refuses by name until a managed workload binds it.
    expect(() => privateProviderOperation(binding, 'invoke')('source-registration')).toThrow(expect.objectContaining({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND' }));
    const graph = applicationGraphFor(application.composition);
    const provider = graph?.nodes.find(node => node.kind === 'provider'
      && node.interface === 'PrivateProfileCallable');
    expect(provider).toMatchObject({ config: { assemblyProfile: { branches: [
      expect.objectContaining({ variant: 'development', privateRuntime: expect.any(Object) }),
      expect.objectContaining({ variant: 'production', privateRuntime: expect.any(Object) }),
    ] } } });
  });

  it('wraps only the matching qualified private constructor as a concrete profile implementation', () => {
    const accepts = (value: unknown): value is CallableImplementation => Boolean(
      value && typeof value === 'object' && typeof Reflect.get(value, 'invoke') === 'function',
    );
    const Private = defineApplicationProvider<CallableImplementation>({
      interface: 'PrivateWrappedCallable', version: 'v1', accepts,
    }).named('primary');
    const Other = defineApplicationProvider<CallableImplementation>({
      interface: 'OtherWrappedCallable', version: 'v1', accepts,
    }).named('primary');
    const runtime = defineApplicationProviderRuntime(Private, {
      implementation: 'callable', validate: accepts,
      construct: async () => ({ kind: 'callable' as const, async invoke(input: string) { return input; } }),
    });
    const options = {
      provider: { package: '@example/private-callable', export: 'create', version: '1.0.0' },
      configuration: { kind: 'callable' }, runtimeAdapter: '@example/private-callable/runtime',
      readiness: 'private-callable.ready.v1', lifecycle: 'external' as const,
      migration: 'private-callable.migration.v1', evidence: ['private-callable.conformance'],
      maturity: 'beta' as const, value: runtime,
    };
    const implementation = defineApplicationCapabilityImplementation(Private, options);
    expect(applicationCapabilityImplementationMetadata(implementation)?.provider.export).toBe('create');
    expect(() => defineApplicationCapabilityImplementation(Other, options)).toThrow(
      /received private runtime construction for/u,
    );
    expect(() => defineApplicationCapabilityImplementation(Private, {
      ...options, value: { kind: 'callable' } as CallableImplementation,
    })).toThrow(/does not satisfy PrivateWrappedCallable\/v1/u);
  });

  it('retains bound and inline private constructors on their exact implementation-plan identities', () => {
    const accepts = (value: unknown): value is CallableImplementation => Boolean(
      value && typeof value === 'object' && typeof Reflect.get(value, 'invoke') === 'function',
    );
    const Upstream = defineApplicationProvider<CallableImplementation>({
      interface: 'PrivateInlineUpstream', version: 'v1', accepts,
    }).named('primary');
    const Consumer = defineApplicationProvider<CallableImplementation>({
      interface: 'PrivateInlineConsumer', version: 'v1', accepts,
    }).named('primary');
    const upstream = defineApplicationCapabilityImplementation(Upstream, {
      provider: { package: '@example/private-upstream', export: 'create', version: '1.0.0' },
      configuration: { kind: 'upstream' }, runtimeAdapter: '@example/private-upstream/runtime',
      readiness: 'upstream.ready.v1', lifecycle: 'external',
      migration: 'upstream.migration.v1', maturity: 'beta',
      value: defineApplicationProviderRuntime(Upstream, {
        implementation: 'upstream', validate: accepts,
        credentials: { token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'upstream-token' }, key: 'token' } },
        construct: async () => ({ kind: 'callable' as const, async invoke(input: string) { return input; } }),
      }),
    });
    const consumer = defineApplicationCapabilityImplementation(Consumer, {
      provider: { package: '@example/private-consumer', export: 'create', version: '1.0.0' },
      configuration: { kind: 'consumer' }, runtimeAdapter: '@example/private-consumer/runtime',
      readiness: 'consumer.ready.v1', lifecycle: 'external',
      migration: 'consumer.migration.v1', maturity: 'beta',
      value: defineApplicationProviderRuntime(Consumer, {
        implementation: 'consumer', validate: accepts,
        providers: { upstream: { input: upstream, operations: ['invoke'] } },
        construct: async runtime => ({
          kind: 'callable' as const,
          async invoke(input: string) { return runtime.providers.upstream.invoke(input); },
        }),
      }),
    });
    const catalog = createApplicationAssemblyProfileCatalog('private-inline');
    const plan = catalog.profile('starter', profile => profile.provide(Consumer, consumer)).plan();
    const edge = plan.dependencies.find(({ slot }) => slot === 'upstream');
    const bound = plan.implementations.find(({ id }) => id === edge?.consumer);
    const inline = plan.implementations.find(({ id }) => id === edge?.dependency);
    expect(bound?.privateRuntime).toMatchObject({ implementation: 'consumer' });
    expect(bound?.privateRuntime?.providers).toEqual([{ slot: 'upstream', operations: ['invoke'] }]);
    expect(inline?.privateRuntime).toMatchObject({ implementation: 'upstream' });
    expect(inline?.privateRuntime?.credentials).toEqual([
      expect.objectContaining({ alias: 'token', secret: expect.objectContaining({ name: 'upstream-token' }) }),
    ]);
    expect(inline?.identity.source).toBe('inline');
    expect(plan.bindings.map(({ implementation }) => implementation)).toEqual([bound?.id]);
    const rejectUndeclaredOperation = () => defineApplicationProviderRuntime(Consumer, {
      implementation: 'consumer', validate: accepts,
      providers: { upstream: { input: upstream,
        // @ts-expect-error Private constructors can request only callable provider members.
        operations: ['missing'],
      } },
      construct: async () => ({ kind: 'callable' as const, async invoke(input: string) { return input; } }),
    });
    expect(rejectUndeclaredOperation).toBeTypeOf('function');
  });

  it('records local and Kubernetes workflow gateways as concrete profile bindings', () => {
    const application = app('workflow-gateway-profiles');
    application.profile('local', profile => {
      profile.provide(WorkflowGateway, WorkflowGateway.local());
    });
    application.profile('kubernetes', profile => {
      profile.provide(WorkflowGateway, WorkflowGateway.kubernetes());
    });

    const local = application.implementationPlan('local');
    const kubernetes = application.implementationPlan('kubernetes');
    expect(local.bindings[0]?.capability.interface).toBe('WorkflowGateway@v1alpha1');
    expect(local.implementations[0]).toMatchObject({
      configuration: { kind: 'local-workflow-gateway' },
      runtimeAdapter: '@archimancy/server/local-resource',
    });
    expect(kubernetes.implementations[0]).toMatchObject({
      configuration: { kind: 'kubernetes-workflow-gateway' },
      runtimeAdapter: '@archimancy/runtime-kubernetes/workflow-gateway-admission',
      deploymentFamily: 'kubernetes',
    });
  });

  it('separates callable runtime values from Secret-safe deployment configuration', async () => {
    const application = app('callable-provider');
    const callable = defineApplicationCapabilityImplementation(Callable, {
      provider: { package: '@example/callable', export: 'create', version: '1.0.0' },
      configuration: {
        kind: 'callable',
        endpoint: 'https://service.example.test',
      },
      runtimeAdapter: '@example/callable/runtime',
      readiness: 'callable.ready.v1',
      lifecycle: 'external',
      migration: 'callable.migration.v1',
      evidence: ['callable.conformance'],
      maturity: 'beta',
      value: {
        kind: 'callable',
        runtimeValue: 'production',
        async invoke(input) {
          return `called:${input}`;
        },
      },
    });

    application.profile('production', profile => {
      profile.provide(Callable, callable);
    });

    const plan = application.implementationPlan('production');
    expect(plan.implementations[0]?.configuration).toEqual({
      kind: 'callable',
      endpoint: 'https://service.example.test',
    });
    expect(plan.implementations[0]?.callableRuntime).toEqual({
      kind: 'runtime',
      runtime: {
        env: { PROFILE_CALLABLE_MODE: 'production' },
      },
    });
    expect(JSON.stringify(plan)).not.toContain('invoke');
    await expect(callable.invoke('input')).resolves.toBe('called:input');
  });

  it('authors and resolves target-free profiles from the canonical application builder', () => {
    const application = app('profiled-application');
    const definition = application.profile('production', profile => {
      profile.provide(Database, database('external'));
      profile.provide(Scheduler, scheduler());
    });

    expect(definition.name).toBe('production');
    expect(application.assemblyProfiles.list().map(profile => profile.name)).toEqual([
      'production',
    ]);
    expect(application.implementationPlan('production')).toEqual(definition.plan());
    expect(application.implementationPlan('production').profile.id).toBe('production');
  });

  it('authors a target-free profile and resolves deterministic implementation identity', () => {
    const catalog = createApplicationAssemblyProfileCatalog('chirp');
    const safety = profileFragment('production-safety', profile => {
      profile.defaults({ retention: 'retain', deletionApproval: 'required' });
      profile.qualify({ id: 'production-evidence' });
    });
    const postgres = database('external');
    const profile = catalog.profile('production', builder => {
      builder.include(safety);
      builder.provide(Database, postgres);
      builder.provide(Scheduler, scheduler());
    });

    const plan = profile.plan();
    expect(plan.profile.id).toBe('production');
    expect(profile.fragments).toEqual(['production-safety']);
    expect(profile.defaults).toEqual({ retention: 'retain', deletionApproval: 'required' });
    expect(plan.bindings).toHaveLength(2);
    expect(plan.implementations).toHaveLength(2);
    expect(plan.implementations.every(({ identity }) => identity.source === 'binding')).toBe(true);
    expect(plan.implementations.find(({ identity }) => identity.provider.export === 'postgres')?.configuration)
      .toEqual({ kind: 'database', endpoint: 'external' });
    expect(JSON.stringify(plan)).not.toContain('DATABASE_ENDPOINT=');
  });

  it('preserves explicit identity across profile names without renaming provider resources', () => {
    const firstCatalog = createApplicationAssemblyProfileCatalog('chirp');
    const secondCatalog = createApplicationAssemblyProfileCatalog('chirp');
    const implementation = database('external').identified('control-database.v1');
    const first = firstCatalog.profile('production', profile => {
      profile.provide(Database, implementation);
    }).plan();
    const second = secondCatalog.profile('renamed-production', profile => {
      profile.provide(Database, implementation);
    }).plan();

    expect(second.implementations[0]?.id).toBe(first.implementations[0]?.id);
    expect(second.implementations[0]?.identity.explicitName).toBe('control-database.v1');
  });

  it('reuses one implementation identity across default and qualified capability bindings', () => {
    const catalog = createApplicationAssemblyProfileCatalog('chirp');
    const postgres = database('external');
    const plan = catalog.profile('production', (profile) => {
      profile.provide(Database, postgres);
      profile.provide(Database.named('models'), postgres);
    }).plan();

    expect(plan.bindings).toHaveLength(2);
    expect(new Set(plan.bindings.map(({ implementation }) => implementation)).size).toBe(1);
    expect(plan.implementations).toHaveLength(1);
    expect(plan.bindings.map(({ capability }) => capability.qualifier ?? 'default').sort())
      .toEqual(['default', 'models']);
  });

  it('keeps a bound dependency identity when a consumer sorts before it', () => {
    const Shared = defineApplicationProvider<DatabaseImplementation>({
      interface: 'ZSharedDatabase', version: 'v1', guarantees: ['transactions'],
      accepts: (value): value is DatabaseImplementation => Boolean(value && typeof value === 'object'
        && Reflect.get(value, 'kind') === 'database'),
    });
    const Consumer = defineApplicationProvider<OperatorImplementation>({
      interface: 'AConsumerOperator', version: 'v1',
      accepts: (value): value is OperatorImplementation => Boolean(value && typeof value === 'object'
        && Reflect.get(value, 'kind') === 'operator'),
    });
    const shared = defineApplicationCapabilityImplementation(Shared, {
      provider: { package: '@example/shared', export: 'postgres', version: '1.0.0' },
      runtimeAdapter: '@example/shared/runtime', readiness: 'shared.ready.v1',
      lifecycle: 'external', migration: 'shared.migration.v1', maturity: 'external',
      value: { kind: 'database', endpoint: 'postgres.example.test' },
    });
    const consumer = defineApplicationCapabilityImplementation(Consumer, {
      provider: { package: '@example/consumer', export: 'operator', version: '1.0.0' },
      runtimeAdapter: '@example/consumer/runtime', readiness: 'consumer.ready.v1',
      lifecycle: 'application', migration: 'consumer.migration.v1', maturity: 'beta',
      dependencies: [{ slot: 'database', requirement: Shared,
        requiredGuarantees: ['transactions'], operations: [], input: shared }],
      value: { kind: 'operator' },
    });
    const catalog = createApplicationAssemblyProfileCatalog('shared-identity');
    const full = catalog.profile('full', profile => {
      profile.provide(Consumer, consumer);
      profile.provide(Shared, shared);
    }).plan();
    const sharedOnly = catalog.profile('shared-only', profile => profile.provide(Shared, shared)).plan();
    const bound = full.implementations.find(candidate => candidate.identity.capability.interface === 'ZSharedDatabase@v1');
    expect(bound?.identity.source).toBe('binding');
    expect(bound?.id).toBe(sharedOnly.implementations[0]?.id);
    expect(full.dependencies).toEqual([expect.objectContaining({ dependency: bound?.id, slot: 'database' })]);
  });

  it('retains reusable and inline dependency topology without exposing private authority', () => {
    const postgres = database('external');
    const schedule = scheduler();
    const databaseOperations = ['transaction.use'];
    const databaseDependency = {
      slot: 'database', requirement: Database,
      requiredGuarantees: ['transactions'],
      operations: databaseOperations, input: postgres,
    };
    const operator = defineApplicationCapabilityImplementation(Operator, {
      provider: { package: '@example/operator', export: 'distributed', version: '1.0.0' },
      configurationDigest: digest('d'),
      runtimeAdapter: '@example/operator/runtime',
      deploymentContributor: '@example/operator/deployment',
      readiness: 'operator.ready.v1',
      lifecycle: 'application',
      migration: 'operator.migration.v1',
      evidence: ['operator.conformance'],
      maturity: 'beta',
      dependencies: [
        databaseDependency,
        {
          slot: 'scheduler',
          requirement: Scheduler,
          requiredGuarantees: ['convergence'],
          operations: ['schedule.configure'],
          input: schedule,
        },
      ],
      value: { kind: 'operator' },
    });
    databaseOperations.push('database.admin');
    databaseDependency.slot = 'replacement';
    databaseDependency.input = database('local');
    const catalog = createApplicationAssemblyProfileCatalog('chirp');
    const plan = catalog.profile('production', profile => {
      profile.provide(Database, postgres);
      profile.provide(Operator, operator);
    }).plan();

    expect(plan.implementations).toHaveLength(3);
    const databaseNode = plan.implementations.find(({ identity }) => identity.provider.export === 'postgres');
    expect(plan.dependencies.filter(({ dependency }) => dependency === databaseNode?.id)).toHaveLength(1);
    expect(plan.dependencies.find(({ slot }) => slot === 'database')?.operations)
      .toEqual(['transaction.use']);
    expect(plan.dependencies.every(({ visibility }) => visibility === 'private')).toBe(true);
    expect(plan.bindings.some(({ implementation }) => implementation === databaseNode?.id)).toBe(true);
  });

  it('fails closed for opaque implementations, duplicate authorities, and missing profiles', () => {
    const catalog = createApplicationAssemblyProfileCatalog('chirp');
    expect(() => catalog.profile('opaque', profile => {
      profile.provide(Database, { kind: 'database', endpoint: 'opaque' } as never);
    })).toThrow(/not an inspectable capability implementation/u);
    expect(() => catalog.profile('duplicate', profile => {
      profile.provide(Database, database('local'));
      profile.provide(Database, database('external'));
    })).toThrow(/binds .* more than once/u);
    expect(() => catalog.plan('missing')).toThrow(/Available profiles/u);
  });

  it('accepts maintained constructors without exposing implementation-plan ceremony', () => {
    const application = app('maintained-providers');
    const database = MaintainedDatabase.postgres({
      name: 'primary',
      storage: { size: '20Gi' },
    }).identified('primary-database.v1');

    const rejectWrongCapability = (profile: import('../src/index.js').ApplicationAssemblyProfileBuilder) => {
      // @ts-expect-error A Scheduler implementation cannot satisfy TransactionalDatabase.
      profile.provide(TransactionalDatabase, MaintainedScheduler.cronJob({ namespace: 'application-system' }));
    };
    expect(rejectWrongCapability).toBeTypeOf('function');

    const mixedLegacyToken = (profile: import('../src/index.js').ApplicationAssemblyProfileBuilder) => {
      profile.provide(IndexStore, IndexStore.valkey());
      profile.provide(IndexStore.named('online'), IndexStore.valkey());
      // @ts-expect-error A scheduler cannot satisfy the object arm of an IndexStore token.
      profile.provide(IndexStore, MaintainedScheduler.cronJob({ namespace: 'application-system' }));
    };
    expect(mixedLegacyToken).toBeTypeOf('function');

    application.profile('production', profile => {
      profile.provide(TransactionalDatabase, database);
      profile.provide(MaintainedSearch, MaintainedSearch.postgres({ database }));
      profile.provide(MaintainedScheduler, MaintainedScheduler.cronJob({
        namespace: 'application-system',
      }));
    });

    const plan = application.implementationPlan('production');
    expect(plan.implementations.map(({ identity }) => identity.provider.export).sort()).toEqual([
      'Database.postgres',
      'Scheduler.cronJob',
      'Search.postgres',
    ]);
    expect(plan.implementations.find(({ identity }) =>
      identity.provider.export === 'Database.postgres')?.identity.explicitName)
      .toBe('primary-database.v1');
    expect(plan.implementations.every(({ configurationSources }) =>
      configurationSources.length === 0)).toBe(true);
    expect(plan.dependencies).toHaveLength(1);
    expect(plan.dependencies[0]).toMatchObject({
      slot: 'database',
      resolution: 'implementation',
      visibility: 'private',
    });
  });

  it('uses an owned PostgreSQL provider to identify Kubernetes deployment without assigning a family to an external connection', () => {
    const owned = MaintainedDatabase.postgres({ name: 'owned', database: 'application' });
    const external = MaintainedDatabase.postgres({
      name: 'external', database: 'application', ownership: 'external', provision: false,
      connectionSecret: { apiVersion: 'v1', kind: 'Secret', name: 'external-postgres' },
    });
    const existingCluster = MaintainedDatabase.postgres({
      name: 'existing-cluster', database: 'application',
      cluster: { apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster', name: 'retained-postgres' },
    });
    expect(applicationCapabilityImplementationMetadata(owned)?.deploymentFamily).toBe('kubernetes');
    expect(applicationCapabilityImplementationMetadata(external)?.deploymentFamily).toBeUndefined();
    expect(applicationCapabilityImplementationMetadata(external)?.lifecycle).toBe('external');
    expect(applicationCapabilityImplementationMetadata(existingCluster)?.deploymentFamily).toBeUndefined();
    expect(applicationCapabilityImplementationMetadata(existingCluster)?.lifecycle).toBe('external');
  });

  it('resolves the complete finite Job implementation graph while reusing shared authorities', () => {
    const application = app('finite-job-provider-graph');
    const database = MaintainedDatabase.postgres({
      name: 'jobs',
      database: 'jobs',
    }).identified('jobs-database.v1');
    const eventLog = defineApplicationCapabilityImplementation(EventLog, {
      provider: { package: '@example/event-log', export: 'jetstream', version: '1.0.0' },
      configurationDigest: digest('f'),
      runtimeAdapter: '@example/event-log/runtime',
      deploymentContributor: '@example/event-log/deployment',
      readiness: 'event-log.ready.v1',
      lifecycle: 'application',
      migration: 'event-log.migration.v1',
      evidence: ['event-log.conformance'],
      maturity: 'beta',
      value: { kind: 'nats-jetstream', name: 'jobs-events' },
    }).identified('jobs-events.v1');
    const registry = defineApplicationCapabilityImplementation(ContainerRegistry, {
      provider: { package: '@example/registry', export: 'oci', version: '1.0.0' },
      configurationDigest: digest('1'),
      runtimeAdapter: '@example/registry/runtime',
      readiness: 'registry.ready.v1',
      lifecycle: 'external',
      migration: 'registry.migration.v1',
      evidence: ['registry.conformance'],
      maturity: 'external',
      value: {
        kind: 'oci-container-registry',
        endpoint: ContainerRegistry.origin('https://registry.example.test'),
      },
    }).identified('jobs-registry.v1');
    const cluster = KubernetesCluster.current({ namespace: 'application-jobs' });
    const queue = Queue.jetStream({ eventLog });
    const executionHost = FiniteExecutionHost.kubernetes({ cluster, registry });
    const results = JobResultStore.postgres({ database });
    const schedule = MaintainedScheduler.postgres({ database });
    const runtime = JobRuntime.kubernetes({
      cluster,
      queue,
      executionHost,
      results,
      scheduler: schedule,
      events: eventLog,
      maximumConcurrency: 32,
    });

    application.profile('production-kubernetes', profile => {
      profile.provide(TransactionalDatabase, database);
      profile.provide(EventLog, eventLog);
      profile.provide(ContainerRegistry, registry);
      profile.provide(JobRuntime, runtime);
    });

    const plan = application.implementationPlan('production-kubernetes');
    expect(plan.implementations.map(({ identity }) => identity.provider.export).sort()).toEqual([
      'Database.postgres',
      'FiniteExecutionHost.kubernetes',
      'JobResultStore.postgres',
      'JobRuntime.kubernetes',
      'Queue.jetStream',
      'Scheduler.postgres',
      'jetstream',
      'oci',
    ]);
    expect(plan.dependencies).toHaveLength(9);
    expect(plan.dependencies.filter(({ slot }) => slot === 'database')).toHaveLength(2);
    expect(plan.dependencies.filter(({ slot }) => slot === 'event-log')).toHaveLength(1);
    expect(plan.dependencies.filter(({ slot }) => slot === 'events')).toHaveLength(1);
    expect(plan.dependencies.every(({ visibility }) => visibility === 'private')).toBe(true);
    expect(plan.bindings).toHaveLength(4);
  });

  it('assembles the frozen AWS hosting profile from recursive typed implementations', () => {
    const application = app('aws-hosting-profile');
    const account = AWS.account({
      accountId: config.env('AWS_ACCOUNT_ID'),
      region: config.env('AWS_REGION'),
      credentials: secret.env('AWS_CREDENTIALS'),
    });
    const registry = ContainerRegistry.ecr({ account });
    const host = ApplicationHost.aws({ account, registry });
    const certificate = Certificate.acm({ account, domain: config.env('APPLICATION_DOMAIN') });
    const dns = DnsPublication.route53({
      account,
      zone: config.env('ROUTE53_ZONE'),
      hostname: config.env('APPLICATION_DOMAIN'),
    });
    const exposure = HttpExposure.aws({ account, host, certificate, dns });
    const attachments = ObjectStorage.s3({
      account,
      retention: 'retain',
    });

    application.profile('production-aws', profile => {
      profile.provide(ContainerRegistry, registry);
      profile.provide(ApplicationHost, host);
      profile.provide(Certificate, certificate);
      profile.provide(DnsPublication, dns);
      profile.provide(HttpExposure, exposure);
      profile.provide(ObjectStorage, attachments);
    });

    const plan = application.implementationPlan('production-aws');
    expect(plan.implementations.map(({ identity }) => identity.provider.export).sort()).toEqual([
      'ApplicationHost.aws',
      'Certificate.acm',
      'ContainerRegistry.ecr',
      'DnsPublication.route53',
      'HttpExposure.aws',
      'ObjectStorage.s3',
    ]);
    expect(plan.dependencies.map(({ slot }) => slot).sort()).toEqual([
      'certificate',
      'dns',
      'host',
      'registry',
    ]);
    expect(plan.implementations.find(({ identity }) => identity.provider.export === 'ObjectStorage.s3'))
      .toMatchObject({ lifecycle: 'retained' });
    expect(plan.implementations.every(({ configurationSources }) => configurationSources.length > 0)).toBe(true);
  });

  it('assembles the frozen Kubernetes hosting vocabulary and preserves a qualified root binding', () => {
    const application = app('kubernetes-hosting-profile');
    const PrimaryDatabase = TransactionalDatabase.named('primary');
    const cluster = KubernetesCluster.current({ namespace: 'application' });
    const database = MaintainedDatabase.postgres({
      name: 'application',
      database: 'application',
      namespace: 'application',
      ownership: 'direct-provisioned',
      lifecycle: { deletionPolicy: 'retain' },
      storage: { size: '20Gi' },
    });
    const registry = ContainerRegistry.harbor({
      endpoint: ContainerRegistry.origin('https://registry.example.test'),
      project: 'application',
      pushCredentials: {
        apiVersion: 'v1', kind: 'Secret', namespace: 'application', name: 'registry-push', dockerConfigJsonKey: '.dockerconfigjson',
      },
      pullSecret: {
        apiVersion: 'v1', kind: 'Secret', namespace: 'application', name: 'registry-pull',
      },
    });
    const host = ApplicationHost.kubernetes({ cluster, registry, namespace: 'application' });
    const certificate = Certificate.certManager({
      cluster,
      issuerRef: { name: 'letsencrypt', kind: 'ClusterIssuer' },
    });
    const dns = DnsPublication.externalDns({
      cluster,
      hostname: config.env('APPLICATION_DOMAIN'),
    });
    const exposure = HttpExposure.kubernetes({ cluster, host, certificate, dns });
    const objects = ObjectStorage.rookCeph({
      cluster,
      namespace: 'application',
      bucket: 'application-objects',
      endpoint: 'http://rook-ceph-rgw.rook-ceph.svc:80',
      credentialsSecret: {
        apiVersion: 'v1', kind: 'Secret', namespace: 'application', name: 'application-objects',
      },
      storageClassName: 'ceph-bucket-retain',
    });

    application.profile('production-kubernetes-hosting', profile => {
      profile.provide(PrimaryDatabase, database);
      profile.provide(ContainerRegistry, registry);
      profile.provide(ApplicationHost, host);
      profile.provide(Certificate, certificate);
      profile.provide(DnsPublication, dns);
      profile.provide(HttpExposure, exposure);
      profile.provide(ObjectStorage, objects);
    });

    const plan = application.implementationPlan('production-kubernetes-hosting');
    expect(plan.bindings.find(({ capability }) => capability.interface === 'TransactionalDatabase@v1alpha1'))
      .toMatchObject({ capability: { qualifier: 'primary' } });
    expect(plan.implementations.map(({ identity }) => identity.provider.export).sort()).toEqual([
      'ApplicationHost.kubernetes',
      'Certificate.certManager',
      'ContainerRegistry.harbor',
      'Database.postgres',
      'DnsPublication.externalDns',
      'HttpExposure.kubernetes',
      'ObjectStorage.rookCeph',
    ]);
    expect(plan.dependencies.map(({ slot }) => slot).sort()).toEqual([
      'certificate',
      'dns',
      'host',
      'registry',
    ]);
    expect(plan.implementations.find(({ identity }) => identity.provider.export === 'ApplicationHost.kubernetes'))
      .toMatchObject({ deploymentFamily: 'kubernetes' });
  });

  it('records typed config and Secret provenance without resolving or serializing values', () => {
    interface ExternalDatabaseImplementation extends DatabaseImplementation {
      readonly credential: ReturnType<typeof secret.env>;
      readonly port: ReturnType<typeof config.env.integer>;
    }
    const ExternalDatabase = defineApplicationProvider<ExternalDatabaseImplementation>({
      interface: 'ExternalProfileDatabase',
      version: 'v1',
      guarantees: ['transactions'],
      accepts: (value): value is ExternalDatabaseImplementation => Boolean(
        value && typeof value === 'object' && Reflect.get(value, 'kind') === 'database',
      ),
    });
    const implementation = defineApplicationCapabilityImplementation(ExternalDatabase, {
      provider: { package: '@example/database', export: 'external', version: '1.0.0' },
      configurationDigest: digest('e'),
      configurationSources: [
        { kind: 'config', reference: 'DATABASE_PORT', required: false },
        { kind: 'secret', reference: 'DATABASE_CREDENTIAL', required: true },
      ],
      runtimeAdapter: '@example/database/runtime',
      readiness: 'database.connection.v1',
      lifecycle: 'external',
      migration: 'database.external-migration.v1',
      maturity: 'external',
      value: {
        kind: 'database',
        endpoint: 'external',
        credential: secret.env('DATABASE_CREDENTIAL', {
          contract: { version: 'v1', keys: ['url'] },
        }),
        port: config.env.integer('DATABASE_PORT', { default: 5432 }),
      },
    });
    const plan = createApplicationAssemblyProfileCatalog('secret-safe')
      .profile('production', profile => profile.provide(ExternalDatabase, implementation))
      .plan();

    expect(plan.implementations[0]?.configurationSources).toEqual([
      { kind: 'config', reference: 'DATABASE_PORT', required: false },
      { kind: 'secret', reference: 'DATABASE_CREDENTIAL', required: true },
    ]);
    expect(JSON.stringify(plan)).not.toContain('DATABASE_CREDENTIAL=');
    expect(() => secret.env('not-a-valid-env-name')).toThrow(/valid variable name/u);
  });
});


describe('maintained host and identity profile implementations', () => {
  it('retains concrete registry constructor identity in selected profiles', () => {
    const application = app('registry-profile');
    application.profile('starter', profile => {
      profile.provide(ContainerRegistry, ContainerRegistry.orbstack());
    });
    application.profile('remote', profile => {
      profile.provide(ContainerRegistry, ContainerRegistry.oci({
        endpoint: ContainerRegistry.origin('https://registry.example.test'),
      }));
    });
    for (const [profile, expectedConstructor] of [
      ['starter', 'ContainerRegistry.orbstack'],
      ['remote', 'ContainerRegistry.oci'],
    ] as const) {
      const plan = application.implementationPlan(profile);
      const binding = plan.bindings.find(item => item.id === 'binding:ContainerRegistry@v1alpha1:default');
      const selected = plan.implementations.find(item => item.id === binding?.implementation);
      expect(selected?.identity.provider.export).toBe(expectedConstructor);
      expect(selected?.lifecycle).toBe('external');
    }
  });

  it('resolves the public starter profile without application-side metadata wrappers', () => {
    const application = app('entry-profile-regression');
    const authenticate = async () => { throw new Error('test authentication denied'); };
    const identity = IdentityProvider.from(authenticate);
    const host = ApplicationHost.managed({ name: 'entry-web', replicas: 1 });
    application.profile('local', profile => {
      profile.provide(IdentityProvider, identity);
      profile.provide(ApplicationHost, host);
    });
    const plan = application.implementationPlan('local');
    expect(plan.implementations).toHaveLength(2);
    expect(identity.authenticate).toBe(authenticate);
    expect(JSON.stringify(plan)).toContain('test authentication denied');
    expect(typeof applicationCapabilityImplementationMetadata(identity)?.configuration).toBe('object');
    expect(applicationCapabilityImplementationMetadata(identity)?.provider.export).toBe('IdentityProvider.from');
    expect(applicationCapabilityImplementationMetadata(host)?.provider.export).toBe('ApplicationHost.managed');
    expect(plan.implementations.find(implementation => implementation.identity.provider.export === 'ApplicationHost.managed')?.deploymentContributor)
      .toBe('@archimancy/deployment-compiler/providers/managed-application-host');
  });

  it('distinguishes callback behavior in configuration identity and preserves named database dependency', () => {
    const application = app('identity-dependency-regression');
    const database = application.provide(TransactionalDatabase, TransactionalDatabase.postgres({
      name: 'identity', clusterName: 'identity-db', namespace: 'identity-test', database: 'identity',
    }));
    const first = IdentityProvider.from(async () => { throw new Error('first'); }, { dependencies: { database } });
    const second = IdentityProvider.from(async () => { throw new Error('second'); }, { dependencies: { database } });
    expect(applicationCapabilityImplementationMetadata(first)?.configurationDigest)
      .not.toBe(applicationCapabilityImplementationMetadata(second)?.configurationDigest);
    expect(applicationIdentityProviderDatabaseDependency(first.identified('named-identity')))
      .toEqual(applicationIdentityProviderDatabaseDependency(first));
    expect(applicationIdentityProviderDatabaseDependency(first)?.interface).toBe('TransactionalDatabase');
    expect(() => application.provide(IdentityProvider, first)).not.toThrow();
    expect(() => application.provide(ApplicationHost, ApplicationHost.managed())).not.toThrow();
  });
});
