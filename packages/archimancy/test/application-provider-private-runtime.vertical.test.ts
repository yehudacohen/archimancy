// typecast-file-boundary: negative fixtures deliberately pass malformed erased values to the public validation boundary.
import {
  app,
  applicationGraphFor,
  config,
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
  defineApplicationProviderRuntime,
  privateProviderOperation,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import { applicationCallableProviderDependencies } from '../src/application-provider-dependencies.js';
import { applicationProviderPrivateRuntimeFor } from '../src/application-providers.js';
import {
  createDocumentTransformerFixture,
  type DocumentTransformerFixture,
  isDocumentTransformerFixture,
} from './fixtures/provider-private-runtime';

const Installation = type({ profile: "'starter' | 'dedicated' | 'external'" });

describe('provider-private runtime authoring', () => {
  it('passes one exact non-secret policy to the selected constructor', () => {
    const Transformer = defineApplicationProvider<DocumentTransformerFixture>({
      interface: 'PolicyTransformer', version: 'v1', accepts: isDocumentTransformerFixture,
    });
    const policy = { kind: 'remote', rules: { paths: ['/records'] } };
    const runtime = defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote', validate: isDocumentTransformerFixture,
      parameters: policy,
      construct: async (selected) => ({
        kind: 'remote' as const,
        transform: async (input: string) => `${selected.parameters.rules.paths[0]}:${input}`,
      }),
    });
    const implementation = () => defineApplicationCapabilityImplementation(Transformer, {
      provider: { package: '@example/transformer', export: 'create', version: '1.0.0' },
      configuration: policy, runtimeAdapter: '@example/transformer/runtime',
      readiness: 'transformer.ready.v1', lifecycle: 'application',
      migration: 'transformer.migration.v1', maturity: 'experimental', value: runtime,
    });
    expect(applicationProviderPrivateRuntimeFor(runtime)?.contract.parameters).toEqual(policy);
    policy.rules.paths[0] = '/changed';
    expect(applicationProviderPrivateRuntimeFor(runtime)?.contract.parameters).toEqual({
      kind: 'remote', rules: { paths: ['/records'] },
    });
    expect(() => implementation()).toThrow('must equal the selected implementation configuration');
    policy.rules.paths[0] = '/records';
    const application = app('policy-transformer');
    application.profile('local', profile => profile.provide(Transformer, implementation()));
    expect(application.implementationPlan('local').implementations[0]?.privateRuntime?.parameters)
      .toEqual({ kind: 'remote', rules: { paths: ['/records'] } });
  });

  it.each(['primary', 'secondary'])('retains base private-constructor metadata under selected named %s binding', qualifier => {
    const Reader = defineApplicationProvider<DocumentTransformerFixture>({
      interface: 'NeutralSelectedPrivateReader', version: 'v1', accepts: isDocumentTransformerFixture,
    });
    const selected = Reader.named(qualifier);
    const binding = (qualifiedConstructor: boolean) => {
      const token = qualifiedConstructor ? selected : Reader;
      const runtime = defineApplicationProviderRuntime(token, {
        implementation: 'remote', validate: isDocumentTransformerFixture,
        construct: async () => { throw new Error('NEUTRAL_CONSTRUCTOR_MUST_NOT_RUN'); },
      });
      expect(applicationProviderPrivateRuntimeFor(runtime)?.token).toBe(token);
      const implementation = defineApplicationCapabilityImplementation(token, {
        provider: { package: '@example/neutral-reader', export: 'create', version: '1.0.0' },
        configuration: { kind: 'remote' }, runtimeAdapter: '@example/neutral-reader/runtime',
        readiness: 'neutral-reader.ready.v1', lifecycle: 'application',
        migration: 'neutral-reader.migration.v1', maturity: 'experimental', value: runtime,
      });
      const application = app(`neutral-private-reader-${qualifier}-${qualifiedConstructor ? 'qualified' : 'base'}`);
      application.profile('selected', profile => profile.provide(selected, implementation));
      return application.inject(selected);
    };
    const base = binding(false), qualified = binding(true);
    const projected = applicationCallableProviderDependencies({ reader: base });
    expect(projected).toEqual(applicationCallableProviderDependencies({ reader: qualified }));
    expect(projected).toEqual([expect.objectContaining({ identifier: 'reader', projection: 'binding', privateRuntime: true,
      placement: 'providerDependency', provider: expect.objectContaining({ interface: Reader.name,
        qualification: selected.qualification }) })]);
    const read = privateProviderOperation<DocumentTransformerFixture, [string], Promise<string>>(base, 'transform');
    // The authoring placeholder refuses by name until a managed workload binds it.
    expect(() => read('declaration-only')).toThrow(expect.objectContaining({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND' }));
    expect(applicationCallableProviderDependencies({ read })).toEqual([expect.objectContaining({
      identifier: 'read', projection: 'binding', privateRuntime: true,
      provider: expect.objectContaining({ qualification: selected.qualification }),
      operation: expect.objectContaining({ member: 'transform' }),
    })]);
  });

  it('does not promote ordinary selected values or malformed private metadata to private-runtime dependencies', () => {
    const Reader = defineApplicationProvider<DocumentTransformerFixture>({
      interface: 'NeutralOrdinaryReader', version: 'v1', accepts: isDocumentTransformerFixture,
    });
    const selected = Reader.named('primary');
    const application = app('neutral-ordinary-reader');
    const ordinary = defineApplicationCapabilityImplementation(selected, {
      provider: { package: '@example/neutral-reader', export: 'create', version: '1.0.0' },
      configuration: { kind: 'remote' }, runtimeAdapter: '@example/neutral-reader/runtime',
      readiness: 'neutral-reader.ready.v1', lifecycle: 'application',
      migration: 'neutral-reader.migration.v1', maturity: 'experimental',
      value: { kind: 'remote', transform: async input => input },
    });
    application.profile('selected', profile => profile.provide(selected, ordinary));
    const dependencies = applicationCallableProviderDependencies({ reader: application.inject(selected) });
    expect(dependencies).toHaveLength(1);
    expect(dependencies[0]).not.toHaveProperty('privateRuntime');
    expect(dependencies[0]).not.toHaveProperty('projection');
    const runtime = defineApplicationProviderRuntime(Reader, { implementation: 'remote',
      validate: isDocumentTransformerFixture, construct: async () => { throw new Error('NEUTRAL_CONSTRUCTOR_MUST_NOT_RUN'); } });
    const metadata = applicationProviderPrivateRuntimeFor(runtime);
    if (!metadata) throw new Error('NEUTRAL_PRIVATE_METADATA_REQUIRED');
    for (const invalid of [
      { ...metadata, token: { name: Reader.name } },
      { ...metadata, contract: { apiVersion: 'unknown' } },
      { ...metadata, dependencies: {} },
      { ...metadata, token: selected, contract: { apiVersion: 'unknown' } },
    ]) {
      const value = Object.freeze({ [Symbol.for('archimancy.applicationProviderPrivateRuntime')]: invalid });
      expect(applicationCallableProviderDependencies({ value })).toEqual([]);
    }
  });

  it('rejects executable private parameters before reading them', () => {
    const Transformer = defineApplicationProvider<DocumentTransformerFixture>({
      interface: 'SafePolicyTransformer', version: 'v1', accepts: isDocumentTransformerFixture,
    });
    let reads = 0;
    const parameters = Object.defineProperty({}, 'policy', {
      enumerable: true,
      get() { reads += 1; return { paths: ['/'] }; },
    });
    expect(() => defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote', validate: isDocumentTransformerFixture,
      parameters,
      construct: async () => ({ kind: 'remote' as const, transform: async (input: string) => input }),
    })).toThrow('cannot contain accessors');
    expect(reads).toBe(0);
    expect(() => defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote', validate: isDocumentTransformerFixture,
      parameters: { endpoint: config.env('PRIVATE_ENDPOINT') },
      construct: async () => ({ kind: 'remote' as const, transform: async (input: string) => input }),
    })).toThrow('must use typed configuration or credential dependencies');
  });

  it('binds one unqualified private constructor under separate named capabilities', () => {
    const Transformer = defineApplicationProvider<DocumentTransformerFixture>({
      interface: 'ReusablePrivateTransformer', version: 'v1', accepts: isDocumentTransformerFixture,
    });
    const runtime = defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote', validate: isDocumentTransformerFixture,
      construct: async () => ({ kind: 'remote' as const, transform: async (input: string) => input }),
    });
    const implementation = defineApplicationCapabilityImplementation(Transformer, {
      provider: { package: '@example/transformer', export: 'create', version: '1.0.0' },
      configuration: { kind: 'remote' }, runtimeAdapter: '@example/transformer/runtime',
      readiness: 'transformer.ready.v1', lifecycle: 'application',
      migration: 'transformer.migration.v1', maturity: 'experimental', value: runtime,
    });
    const application = app('reusable-private-transformer');
    application.profile('primary', profile => profile.provide(Transformer.named('primary'), implementation));
    application.profile('secondary', profile => profile.provide(Transformer.named('secondary'), implementation));
    for (const [profile, qualifier] of [['primary', 'primary'], ['secondary', 'secondary']] as const) {
      const plan = application.implementationPlan(profile);
      expect(plan.bindings[0]?.capability.qualifier).toBe(qualifier);
      expect(plan.implementations[0]?.privateRuntime?.implementation).toBe('remote');
    }
    const impostor = defineApplicationProvider<DocumentTransformerFixture>({
      interface: 'ReusablePrivateTransformer', version: 'v1', accepts: isDocumentTransformerFixture,
    });
    expect(() => defineApplicationCapabilityImplementation(impostor, {
      provider: { package: '@example/transformer', export: 'create', version: '1.0.0' },
      configuration: { kind: 'remote' }, runtimeAdapter: '@example/transformer/runtime',
      readiness: 'transformer.ready.v1', lifecycle: 'application',
      migration: 'transformer.migration.v1', maturity: 'experimental', value: runtime,
    })).toThrow('another capability or qualifier');
    const qualifiedRuntime = defineApplicationProviderRuntime(Transformer.named('primary'), {
      implementation: 'remote', validate: isDocumentTransformerFixture,
      construct: async () => ({ kind: 'remote' as const, transform: async (input: string) => input }),
    });
    expect(() => defineApplicationCapabilityImplementation(Transformer.named('secondary'), {
      provider: { package: '@example/transformer', export: 'create', version: '1.0.0' },
      configuration: { kind: 'remote' }, runtimeAdapter: '@example/transformer/runtime',
      readiness: 'transformer.ready.v1', lifecycle: 'application',
      migration: 'transformer.migration.v1', maturity: 'experimental', value: qualifiedRuntime,
    })).toThrow('another capability or qualifier');
  });

  it('accepts a qualified database token and preserves its selected profile dependency', () => {
    const Transformer = defineApplicationProvider<DocumentTransformerFixture>({
      interface: 'QualifiedTransformer', version: 'v1', accepts: isDocumentTransformerFixture,
    }).named('primary');
    const Catalog = TransactionalDatabase.named('catalog');
    const runtime = defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote', validate: isDocumentTransformerFixture,
      postgres: { catalog: Catalog },
      construct: async () => ({ kind: 'remote' as const, transform: async (input: string) => input }),
    });
    expect(applicationProviderPrivateRuntimeFor(runtime)?.contract.postgres).toEqual([
      expect.objectContaining({ alias: 'catalog', databaseProviderNodeId: 'provider.transactional-database.v1alpha1.catalog' }),
    ]);
    expect(() => defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote', validate: isDocumentTransformerFixture,
      postgres: { catalog: TransactionalDatabase as never },
      construct: async () => ({ kind: 'remote', transform: async (input: string) => input }),
    })).toThrow('must be a qualified TransactionalDatabase token or injected binding');
  });

  it('retains only exact Secret and database references in the public graph', () => {
    const application = app('document-transformer', {
      namespace: 'documents-system',
      spec: Installation,
      status: type({ ready: 'boolean' }),
    });
    const Transformer = defineApplicationProvider<DocumentTransformerFixture>({
      interface: 'DocumentTransformer',
      version: 'v1',
      accepts: isDocumentTransformerFixture,
    }).named('primary');
    const Catalog = TransactionalDatabase.named('transformer-catalog');
    const profile = application.profile(application.installation.spec, 'profile');
    profile.provide(Catalog)
      .starter(() => TransactionalDatabase.postgres({ name: 'starter-catalog', namespace: 'documents-system' }))
      .dedicated(() => TransactionalDatabase.postgres({ name: 'dedicated-catalog', namespace: 'documents-system' }))
      .external(() => TransactionalDatabase.postgres({ name: 'external-catalog', namespace: 'documents-system' }))
      .exhaustive();
    const catalog = application.inject(Catalog);
    const remote = (variant: string) => defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote',
      validate: isDocumentTransformerFixture,
      credentials: {
        accessToken: {
          secret: { apiVersion: 'v1', kind: 'Secret', name: `transformer-${variant}`, namespace: 'documents-system' },
          key: 'token',
        },
      },
      configuration: { endpoint: config.env.url(`TRANSFORMER_${variant.toUpperCase()}_ENDPOINT`) },
      postgres: { catalog },
      construct: createDocumentTransformerFixture,
    });
    profile.provide(Transformer)
      .starter(() => remote('starter'))
      .dedicated(() => remote('dedicated'))
      .external(() => remote('external'))
      .exhaustive();

    const graph = applicationGraphFor(application.composition);
    const provider = graph?.nodes.find((node) => node.kind === 'provider' && node.interface === 'DocumentTransformer');
    expect(provider).toMatchObject({ config: { profile: { branches: expect.arrayContaining([
      expect.objectContaining({ variant: 'dedicated', privateRuntime: expect.objectContaining({
        credentials: [expect.objectContaining({ alias: 'accessToken', key: 'token' })],
        configuration: [expect.objectContaining({ alias: 'endpoint', reference: 'TRANSFORMER_DEDICATED_ENDPOINT', valueType: 'url' })],
        postgres: [expect.objectContaining({ alias: 'catalog' })],
      }) }),
    ]) } } });
    expect(JSON.stringify(graph)).not.toContain('dependency-secret-value');
  });

  it('rejects blank Secret keys and validators other than the token guard', () => {
    const Transformer = defineApplicationProvider<DocumentTransformerFixture>({
      interface: 'DocumentTransformerValidationFixture',
      version: 'v1',
      accepts: isDocumentTransformerFixture,
    }).named('primary');
    expect(() => defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote',
      validate: isDocumentTransformerFixture,
      credentials: { accessToken: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'transformer' }, key: ' ' } },
      construct: async () => ({ kind: 'remote', transform: async (input: string) => input }),
    })).toThrow('must reference one exact v1 Secret key');
    expect(() => defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote',
      validate: ((candidate: unknown): candidate is DocumentTransformerFixture => isDocumentTransformerFixture(candidate)),
      construct: async () => ({ kind: 'remote', transform: async (input: string) => input }),
    })).toThrow('must be the exact accepts guard');
    expect(() => defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote',
      validate: isDocumentTransformerFixture,
      configuration: { endpoint: { reference: 'not-a-config' } as never },
      construct: async () => ({ kind: 'remote', transform: async (input: string) => input }),
    })).toThrow('must reference one typed environment config binding');
    // Configuration is printed and never redacted: a secret, by name or by default, must be declared with secret.env.
    expect(() => defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote',
      validate: isDocumentTransformerFixture,
      configuration: { endpoint: config.env.url('TRANSFORMER_TOKEN_URL') },
      construct: async () => ({ kind: 'remote', transform: async (input: string) => input }),
    })).toThrow(/^CONFIGURATION_SECRET_SETTING: Provider \S+ configuration endpoint TRANSFORMER_TOKEN_URL: its name says it holds a secret\. .*secret\.env\('TRANSFORMER_TOKEN_URL'\)/u);
    expect(() => defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote',
      validate: isDocumentTransformerFixture,
      configuration: { endpoint: config.env.integer('TRANSFORMER_PORT', { default: 1 }), mode: config.env('TRANSFORMER_MODE') },
      construct: async () => ({ kind: 'remote', transform: async (input: string) => input }),
    })).not.toThrow();
  });

  it('declares selected private callable leaves without constructing a client', () => {
    const application = app('private-operation', {
      namespace: 'documents-system',
      spec: Installation,
      status: type({ ready: 'boolean' }),
    });
    const Transformer = defineApplicationProvider<DocumentTransformerFixture>({
      interface: 'DocumentTransformerOperationFixture',
      version: 'v1',
      accepts: isDocumentTransformerFixture,
    }).named('primary');
    const profile = application.profile(application.installation.spec, 'profile');
    const selected = profile.provide(Transformer);
    const runtime = defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote',
      validate: isDocumentTransformerFixture,
      credentials: {
        accessToken: {
          secret: { apiVersion: 'v1', kind: 'Secret', name: 'transformer-operation', namespace: 'documents-system' },
          key: 'token',
        },
      },
      construct: async () => ({
        kind: 'remote' as const,
        transform: async (input: string) => input,
      }),
    });
    selected
      .starter(() => runtime)
      .dedicated(() => runtime)
      .external(() => runtime)
      .exhaustive();

    const transform = privateProviderOperation<
      DocumentTransformerFixture,
      [string],
      Promise<string>
    >(application.inject(Transformer), 'transform');
    // The authoring placeholder refuses by name until a managed workload binds it.
    expect(() => transform('source-registration')).toThrow(expect.objectContaining({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_OPERATION_UNBOUND' }));
    expect(applicationCallableProviderDependencies({ transform })).toEqual([
      expect.objectContaining({
        identifier: 'transform',
        privateRuntime: true,
        projection: 'binding',
        operation: expect.objectContaining({ member: 'transform' }),
      }),
    ]);
    expect(() => privateProviderOperation(application.inject(Transformer), 'invalid path'))
      .toThrow('must be a static JavaScript property path');
  });

  it('normalizes a URL default into portable private-runtime provenance', () => {
    const Transformer = defineApplicationProvider<DocumentTransformerFixture>({
      interface: 'DocumentTransformerUrlDefaultFixture',
      version: 'v1',
      accepts: isDocumentTransformerFixture,
    }).named('primary');
    const endpoint = Object.freeze({
      apiVersion: 'archimancy.configurationBinding/v1alpha1' as const,
      kind: 'config' as const,
      source: 'environment' as const,
      reference: 'TRANSFORMER_ENDPOINT',
      valueType: 'url' as const,
      required: false,
      default: new URL('https://transformer.example.test/v1'),
    });
    const implementation = defineApplicationProviderRuntime(Transformer, {
      implementation: 'remote',
      validate: isDocumentTransformerFixture,
      configuration: { endpoint },
      construct: async () => ({ kind: 'remote', transform: async (input: string) => input }),
    });
    expect(implementation).toBeTruthy();
    const metadata = Reflect.get(implementation as object, Symbol.for('archimancy.applicationProviderPrivateRuntime')) as {
      contract?: { configuration?: readonly { alias: string; default?: string }[] };
    } | undefined;
    expect(metadata?.contract?.configuration).toEqual([
      expect.objectContaining({ alias: 'endpoint', default: 'https://transformer.example.test/v1' }),
    ]);
  });
});


it('types each private configuration alias as the scalar actually hydrated by its binding', () => {
  const Transformer = defineApplicationProvider<DocumentTransformerFixture>({
    interface: 'TypedConfigurationTransformer', version: 'v1', accepts: isDocumentTransformerFixture,
  });
  const runtime = defineApplicationProviderRuntime(Transformer, {
    implementation: 'typed-configuration', validate: isDocumentTransformerFixture,
    configuration: { issuer: config.env.url('NEUTRAL_PRIVATE_ISSUER'), label: config.env('NEUTRAL_PRIVATE_LABEL'),
      count: config.env.integer('NEUTRAL_PRIVATE_COUNT'), enabled: config.env.boolean('NEUTRAL_PRIVATE_ENABLED') },
    construct: async input => {
      const issuer: string = input.configuration.issuer;
      const label: string = input.configuration.label;
      const count: number = input.configuration.count;
      const enabled: boolean = input.configuration.enabled;
      void issuer; void label; void count; void enabled;
      return { kind: 'remote', transform: async (value: string) => value };
    },
  });
  expect(applicationProviderPrivateRuntimeFor(runtime)?.contract.configuration?.map(slot => slot.valueType))
    .toEqual(['url', 'string', 'integer', 'boolean']);
});

it('keeps an optional configuration binding optional for its private constructor', () => {
  const Transformer = defineApplicationProvider<DocumentTransformerFixture>({
    interface: 'OptionalConfigurationTransformer', version: 'v1', accepts: isDocumentTransformerFixture,
  });
  const runtime = defineApplicationProviderRuntime(Transformer, {
    implementation: 'optional-configuration', validate: isDocumentTransformerFixture,
    configuration: { label: config.env.optional('NEUTRAL_PRIVATE_OPTIONAL_LABEL') },
    construct: async input => {
      const label: string | undefined = input.configuration.label;
      void label;
      return { kind: 'remote', transform: async (value: string) => value };
    },
  });
  expect(applicationProviderPrivateRuntimeFor(runtime)?.contract.configuration)
    .toEqual([expect.objectContaining({ alias: 'label', reference: 'NEUTRAL_PRIVATE_OPTIONAL_LABEL', valueType: 'string', required: false })]);
});
