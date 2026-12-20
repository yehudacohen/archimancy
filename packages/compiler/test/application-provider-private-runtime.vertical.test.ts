// typecast-file-boundary: cloned negative fixtures deliberately mutate validated portable contracts.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  applicationGraphFor,
  config,
  defineApplicationProvider,
  defineApplicationProviderRuntime,
  IdentityProvider,
  privateProviderOperation,
  TransactionalDatabase,
  WorkflowEngine,
} from '@archimancy/archimancy';
import type { ApplicationGraph, ApplicationWorkflowWorkerNode } from '@archimancy/core';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import {
  assertFetchGatewayDoesNotCapturePrivateProvider,
  assertHttpPrivateProviderBindings,
  httpPrivateProviderNeedsReadFileImport,
} from '../src/application-provider-private-runtime.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import {
  privateProviderConstructorModuleFile,
  privateProviderValidatorModuleFile,
} from '../src/application-workflows/provider-private-runtime.js';
import { workflowPrivateProviderResources, workflowResources } from '../src/application-workflows/resources.js';
import {
  generatedWorkerSource,
  generatedWorkflowPrivateProviderSource,
  privateProviderBindingSource,
  writeWorkflowPrivateProviderModules,
} from '../src/application-workflows/source.js';
import { discoverEntrypointExports } from '../src/pipeline/entrypoint-discovery.js';

interface Transformer {
  readonly kind: 'remote';
  transform(input: string): Promise<string>;
}

function isTransformer(candidate: unknown): candidate is Transformer {
  return Boolean(candidate && typeof candidate === 'object'
    && Reflect.get(candidate, 'kind') === 'remote'
    && typeof Reflect.get(candidate, 'transform') === 'function');
}

describe('provider-private workflow construction', () => {
  it('serializes the built-in IdentityProvider guard and rejects a non-selected private runtime precisely', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-private-identity-discovery-'));
    const entrypoint = join(directory, 'entrypoint.ts');
    try {
      await writeFile(entrypoint, `
import { app, config, defineApplicationProviderRuntime, IdentityProvider } from '@archimancy/archimancy';

export const application = app('identity-source-diagnostic');
const identity = defineApplicationProviderRuntime(IdentityProvider, {
  implementation: 'source-diagnostic',
  configuration: {
    issuer: config.env.url('B07_DIAGNOSTIC_ISSUER'),
    audience: config.env.url('B07_DIAGNOSTIC_AUDIENCE'),
    scope: config.env('B07_DIAGNOSTIC_SCOPE'),
  },
  validate: IdentityProvider.accepts!,
  construct: function constructIdentity() {
    return {
      kind: 'identity-provider' as const,
      authenticationMode: 'provider-evidence' as const,
      authenticate: async function noAdmission() { return undefined; },
    };
  },
});
application.provide(IdentityProvider, identity);
`);
      const discovered = await discoverEntrypointExports(entrypoint);
      expect(discovered.ok).toBe(false);
      expect(discovered.ok ? undefined : discovered.error.message)
        .toContain('Wrap it with defineApplicationCapabilityImplementation(...) and select it through app.profile(...)');

      const runtimeOnly = join(directory, 'runtime-only.ts');
      await writeFile(
        runtimeOnly,
        (await readFile(entrypoint, 'utf8'))
          .replace("import { app, config, defineApplicationProviderRuntime, IdentityProvider }", "import { config, defineApplicationProviderRuntime, IdentityProvider }")
          .replace("export const application = app('identity-source-diagnostic');\n", '')
          .replace('const identity = defineApplicationProviderRuntime', 'export const identity = defineApplicationProviderRuntime')
          .replace('application.provide(IdentityProvider, identity);\n', ''),
      );
      const serialized = await discoverEntrypointExports(runtimeOnly);
      expect(serialized.ok, serialized.ok ? undefined : serialized.error.message).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it('closes an authored provider constructor over module helpers during discovery', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-private-provider-discovery-'));
    const entrypoint = join(directory, 'entrypoint.ts');
    try {
      await writeFile(join(directory, 'client-support.ts'), `
export const endpoint = 'https://private-provider.example.test/v1';
`);
      const source = `
import { endpoint } from './client-support.js';
import { defineApplicationProvider, defineApplicationProviderRuntime } from '@archimancy/archimancy';

function hasPrivateClientShape(candidate: unknown): candidate is { readonly endpoint: string; readonly token: string } {
  return Boolean(candidate && typeof candidate === 'object' && 'endpoint' in candidate && 'token' in candidate);
}

function validate(candidate: unknown): candidate is { readonly endpoint: string; readonly token: string } {
  return hasPrivateClientShape(candidate);
}

function createClient(token: string) {
  return { endpoint, token };
}

async function construct(runtime: { readonly credentials: { readonly accessToken: string } }) {
  return createClient(runtime.credentials.accessToken);
}

const PrivateClient = defineApplicationProvider<{ readonly endpoint: string; readonly token: string }>({
  interface: 'PrivateClientFixture', version: 'v1', accepts: validate,
}).named('primary');

export const selected = defineApplicationProviderRuntime(PrivateClient, {
  implementation: 'private-client',
  credentials: { accessToken: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'private-client', namespace: 'fixture' }, key: 'token' } },
  validate,
  construct,
});
`;
      await writeFile(entrypoint, source.replaceAll('\n', ' '));

      const discovered = await discoverEntrypointExports(entrypoint);
      expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);

      const unsafeEntrypoint = join(directory, 'unsafe-entrypoint.ts');
      await writeFile(unsafeEntrypoint, `import { defineApplicationProvider, defineApplicationProviderRuntime } from '@archimancy/archimancy'; function accepts(candidate: unknown): candidate is { readonly endpoint: string; readonly token: string } { return Boolean(candidate && typeof candidate === 'object'); } async function construct(runtime: { readonly credentials: { readonly accessToken: string } }) { return untrustedClient.construct(runtime.credentials.accessToken); } const Provider = defineApplicationProvider<{ readonly endpoint: string; readonly token: string }>({ interface: 'UnsafePrivateClientFixture', version: 'v1', accepts }).named('primary'); export const selected = defineApplicationProviderRuntime(Provider, { implementation: 'private-client', credentials: { accessToken: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'private-client', namespace: 'fixture' }, key: 'token' } }, validate: accepts, construct });`);
      const unsafe = await discoverEntrypointExports(unsafeEntrypoint);
      expect(unsafe.ok).toBe(false);
      expect(unsafe.ok ? undefined : unsafe.error.message).toContain('untrustedClient');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 45_000);

  it('hydrates only the selected provider in the worker and never serializes credentials', () => {
    const graph = privateProviderGraph();
    const contract = contractFor(graph);
    const privateProvider = contract.privateProviderEffects?.providers[0];
    expect(privateProvider?.selectedBy).toBe('schema.spec.profile');
    expect(Array.isArray(privateProvider?.branches)).toBe(true);
    const dedicated = privateProvider?.branches.find(
      (branch) => branch.variant === 'dedicated',
    );
    expect(dedicated?.postgres.map(({ alias }) => alias)).toEqual(['catalog']);
    expect(Array.prototype.map.call(
      contract.privateProviderEffects?.providers ?? [],
      (provider: NonNullable<typeof contract.privateProviderEffects>['providers'][number]) => ({
        providersArray: Array.isArray(contract.privateProviderEffects?.providers),
        branchesArray: Array.isArray(provider.branches),
        providerFlatMap: typeof contract.privateProviderEffects?.providers.flatMap,
        branchFlatMap: typeof provider.branches.flatMap,
      }),
    )).toEqual([{
      providersArray: true,
      branchesArray: true,
      providerFlatMap: 'function',
      branchFlatMap: 'function',
    }]);
    const source = generatedWorkerSource(contract);
    expect(source).toContain("requiredEnv('ARCHIMANCY_PROFILE_VARIANT')");
    expect(source).toContain('/var/run/secrets/archimancy/provider-private/');
    expect(source).toContain('createPrivateProviderPostgres(');
    expect(source).toContain("privateProviderConfiguration(\"TRANSFORMER_DEDICATED_ENDPOINT\", \"url\"");
    expect(source).toContain('parameters: Object.freeze({"policy":{"prefix":"/records"}})');
    expect(source).toContain("throw new Error('Missing provider-private configuration ' + reference + '.')");
    expect(source).toContain('Provider-private credential projection changed or was revoked.');
    expect(source).toContain("event: 'archimancy-provider-private-restart'");
    expect(source).toContain('Reflect.apply(operation, receiver, args)');
    expect(source).not.toContain('runtime-secret-value');
    const deployment = workflowResources(contract, 'transformer-worker', 'example.test/worker:1', 'sha256:1', false)
      .find((resource) => resource.kind === 'Deployment') as unknown as {
        spec: { template: { spec: { containers: Array<{ env: unknown[]; volumeMounts?: unknown[] }>; volumes: unknown[] } } };
      };
    expect(deployment.spec.template.spec.containers[0]?.env).toContainEqual({
      name: 'ARCHIMANCY_PROFILE_VARIANT',
      value: '${schema.spec.profile}',
    });
    expect(deployment.spec.template.spec.containers[0]?.env).toContainEqual({
      name: 'TRANSFORMER_DEDICATED_ENDPOINT',
      valueFrom: { configMapKeyRef: {
        name: 'transformer-dedicated', key: 'endpoint', optional: true,
      } },
    });
    expect(deployment.spec.template.spec.containers[0]?.volumeMounts).toEqual(expect.arrayContaining([
      expect.objectContaining({ mountPath: expect.stringContaining('/provider-private/'), readOnly: true }),
    ]));
    expect(deployment.spec.template.spec.volumes).toEqual(expect.arrayContaining([
      expect.objectContaining({ secret: expect.objectContaining({ optional: true, defaultMode: 0o444 }) }),
    ]));
  });

  it('reaches the private file read in the packed worker with the authoring tree absent', async () => {
    const { imports, initialization } = generatedWorkflowPrivateProviderSource(contractFor(privateProviderGraph()));
    // Keep the generated file-reading helpers; drop package imports and the
    // authored provider constructors so only the packed startup path runs.
    const helpers = initialization.split(/\nconst \w+ = await \(async \(\) => \{\n\s+const variant/u)[0] ?? '';
    const stubbedImports = imports.split('\n').filter(line => !line.includes("'@archimancy/")).join('\n');
    const root = await mkdtemp(join(tmpdir(), 'archimancy-private-file-'));
    try {
      const file = join(root, 'worker.mjs');
      await writeFile(file, `${stubbedImports}
const createApplicationProviderPrivatePostgresRuntime = () => { throw new Error('unreachable'); };
${helpers}
export { createPrivateProviderPostgres };`);
      // static-import-exception: the test loads the worker module it just generated. typecast: its known export.
      const worker = await import(pathToFileURL(file).href) as {
        createPrivateProviderPostgres(path: string, database: string, label: string): Promise<unknown>;
      };
      expect(stubbedImports).not.toMatch(/import \{ readFile \}/u);
      const failure = await worker.createPrivateProviderPostgres(join(root, 'absent'), 'db', 'fixture PostgreSQL').then(
        () => undefined, (error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe('Missing provider-private fixture PostgreSQL.');
      expect(((failure as Error).cause as Error).name).not.toBe('ReferenceError');
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 60_000);

  it('parses when the generated module already imports readFile itself', async () => {
    const { imports, initialization } = generatedWorkflowPrivateProviderSource(contractFor(privateProviderGraph()));
    const helpers = initialization.split(/\nconst \w+ = await \(async \(\) => \{\n\s+const variant/u)[0] ?? '';
    const root = await mkdtemp(join(tmpdir(), 'archimancy-private-file-collision-'));
    try {
      const file = join(root, 'worker.mjs');
      await writeFile(file, `import { readFile } from 'node:fs/promises';
${imports.split('\n').filter(line => !line.includes("'@archimancy/")).join('\n')}
const createApplicationProviderPrivatePostgresRuntime = () => { throw new Error('unreachable'); };
${helpers}
export const own = readFile;
export { createPrivateProviderPostgres };`);
      // static-import-exception: the test loads the worker module it just generated. typecast: its known export.
      const worker = await import(pathToFileURL(file).href) as { own: unknown };
      expect(typeof worker.own).toBe('function');
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 60_000);

  it('describes a rejected workflow-gateway request with its message and at most five bounded frames', () => {
    const source = generatedWorkerSource(contractFor(privateProviderGraph()));
    const start = source.indexOf('function boundedGatewayFailureDetail');
    const end = source.indexOf('function workflowAdmissionRejectionCode');
    expect(start).toBeGreaterThan(-1);
    const describe = new Function(`${source.slice(start, end)}; return boundedGatewayFailureDetail;`)() as (error: unknown) => { message: string; frames?: string[] };
    const error = new TypeError('x'.repeat(1_000));
    error.stack = `TypeError: boom\n${Array.from({ length: 9 }, (_, index) => `    at frame${index} (${'f'.repeat(400)}:${index}:1)`).join('\n')}`;
    const detail = describe(error);
    expect(detail.message).toHaveLength(300);
    expect(detail.frames).toHaveLength(5);
    expect(detail.frames?.every(frame => frame.length <= 200)).toBe(true);
    expect(describe('plain')).toEqual({ message: 'plain' });
    // A failed fetch keeps its network detail in the cause, and its frames when the error itself has none.
    const failed = new TypeError('fetch failed', { cause: Object.assign(new Error('connect timed out'), { code: 'ETIMEDOUT', address: '10.0.0.1', port: 443 }) });
    failed.stack = 'TypeError: fetch failed';
    const withCause = describe(failed) as unknown as { cause: Record<string, string>; frames?: string[] };
    expect(withCause.cause).toMatchObject({ name: 'Error', code: 'ETIMEDOUT', address: '10.0.0.1', port: '443' });
    expect(withCause.frames?.length ?? 0).toBeGreaterThan(0);
  });

  it('fails closed for cross-namespace and incomplete profile branches', () => {
    const unprojected = structuredClone(privateProviderGraph());
    const unprojectedRuntime = privateProfile(unprojected).branches.find(
      (branch) => branch.variant === 'dedicated',
    )?.privateRuntime;
    if (!unprojectedRuntime?.configuration?.[0]) throw new Error('Expected private configuration.');
    delete unprojectedRuntime.configuration[0].kubernetes;
    const unprojectedContract = contractFor(unprojected);
    expect(() => workflowPrivateProviderResources(unprojectedContract))
      .toThrow(/requires an explicit Kubernetes projection for TRANSFORMER_DEDICATED_ENDPOINT/u);

    const wrongConfigNamespace = structuredClone(privateProviderGraph());
    const wrongConfigRuntime = privateProfile(wrongConfigNamespace).branches.find(
      (branch) => branch.variant === 'dedicated',
    )?.privateRuntime;
    if (!wrongConfigRuntime?.configuration?.[0]?.kubernetes) throw new Error('Expected ConfigMap projection.');
    wrongConfigRuntime.configuration[0].kubernetes.configMapKeyRef.namespace = 'other-system';
    expect(() => workflowPrivateProviderResources(contractFor(wrongConfigNamespace)))
      .toThrow(/configuration TRANSFORMER_DEDICATED_ENDPOINT is in namespace other-system/u);

    const crossNamespace = structuredClone(privateProviderGraph());
    const runtime = privateProfile(crossNamespace).branches.find((branch) => branch.variant === 'dedicated')?.privateRuntime;
    if (!runtime) throw new Error('Expected private runtime.');
    runtime.credentials[0]!.secret.namespace = 'other-system';
    expect(() => contractFor(crossNamespace)).toThrow('credential accessToken is in namespace other-system');

    const incomplete = structuredClone(privateProviderGraph());
    const external = privateProfile(incomplete).branches.find((branch) => branch.variant === 'external');
    if (!external) throw new Error('Expected external branch.');
    delete external.privateRuntime;
    expect(() => contractFor(incomplete)).toThrow('must declare runtime construction for every selected profile branch');

    const missingSecret = structuredClone(privateProviderGraph());
    const selected = privateProfile(missingSecret).branches.find((branch) => branch.variant === 'dedicated')?.privateRuntime;
    if (!selected) throw new Error('Expected private runtime.');
    (selected.credentials[0]!.secret as { name?: string }).name = ' ';
    expect((selected.credentials[0]?.secret as { name?: string } | undefined)?.name).toBe(' ');
    expect(() => contractFor(missingSecret)).toThrow('must name one exact v1 Secret key');

    const missingBinding = structuredClone(privateProviderGraph());
    const handler = missingBinding.nodes.find((node) => node.kind === 'taskHandler');
    if (handler?.kind !== 'taskHandler') throw new Error('Expected handler.');
    (handler as unknown as { providerBindings: Array<{ provider: { nodeId: string } }> }).providerBindings[0]!.provider.nodeId = 'provider.missing';
    expect(() => contractFor(missingBinding)).toThrow('references missing callable provider provider.missing');
  });

  it('keeps HTTP private constructors separate from public aliases and workflow imports', () => {
    const binding = {
      identifier: 'transformer',
      provider: { interface: 'TransformerFixture', nodeId: 'provider.transformer' },
      projection: 'implementation',
      privateRuntime: true,
    } as const;
    expect(() => assertHttpPrivateProviderBindings('transform', [
      binding,
      { ...binding, privateRuntime: false, operation: { member: 'transform' } } as never,
    ])).toThrow('both a public operation and a provider-private runtime');
    expect(() => assertHttpPrivateProviderBindings('transform', [
      { ...binding, projection: 'operation' } as never,
    ])).toThrow('must capture its implementation or binding');
    expect(httpPrivateProviderNeedsReadFileImport(true, false)).toBe(true);
    expect(httpPrivateProviderNeedsReadFileImport(true, true)).toBe(false);
    expect(httpPrivateProviderNeedsReadFileImport(false, true)).toBe(false);
    for (const label of [
      'Application actor document',
      'Application schedule document',
      'Application query callback',
    ]) {
      expect(() => assertFetchGatewayDoesNotCapturePrivateProvider(label, binding))
        .toThrow('requires selected server-private execution');
    }
    expect(workflowPrivateProviderResources({ worker: { id: 'http.no-private-effects' } }))
      .toEqual({ environment: [], mounts: [], volumes: [] });
  });

  it('lowers a declared private callable leaf through the selected constructor', () => {
    const graph = privateProviderGraph();
    const contract = contractFor(graph);
    const handler = graph.nodes.find((node) => node.kind === 'taskHandler');
    const binding = handler?.kind === 'taskHandler'
      ? handler.providerBindings?.[0]
      : undefined;
    if (!binding) throw new Error('Expected private provider binding.');
    const source = privateProviderBindingSource(contract, {
      ...binding,
      operation: { member: 'transform' },
    });
    expect(source).toContain('Reflect.apply(operation, receiver, args)');
    expect(source).toContain('does not implement transform for the selected profile');
    expect(() => assertHttpPrivateProviderBindings('transform', [{
      ...binding,
      operation: { member: 'transform' },
    }])).not.toThrow();
  });

  it('emits a typed HTTP route that invokes only the selected private operation', async () => {
    const graph = privateProviderGraph();
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-private-http-'));
    try {
      const artifacts = await emitGeneratedApplicationHttpServers({
        graph,
        outDir: directory,
        entrypoint: new URL('./application-provider-private-runtime.vertical.test.ts', import.meta.url).pathname,
        executionTarget: 'local',
      });
      expect(artifacts).toHaveLength(1);
      const source = await readFile(join(directory, 'private-transformer', 'http.generated.ts'), 'utf8');
      expect(source).toContain('Reflect.apply(operation, receiver, args)');
      expect(source).toContain('Provider-private credential projection changed or was revoked.');
      expect(source).not.toContain('runtime-secret-value');
      const deployment = artifacts[0]?.resources.find(resource => resource.kind === 'Deployment');
      expect(JSON.stringify(deployment)).toContain('"name":"TRANSFORMER_DEDICATED_ENDPOINT","valueFrom":{"configMapKeyRef":{"name":"transformer-dedicated","key":"endpoint","optional":true}}');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('emits executable closed constructor and validator modules', async () => {
    const contract = contractFor(privateProviderGraph());
    const provider = contract.privateProviderEffects?.providers[0];
    if (!provider) throw new Error('Expected provider.');
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-private-provider-'));
    try {
      await writeWorkflowPrivateProviderModules(directory, contract);
      const constructorPath = join(directory, privateProviderConstructorModuleFile(provider.provider.id, 'dedicated'));
      const validatorPath = join(directory, privateProviderValidatorModuleFile(provider.provider.id, 'dedicated'));
      // static-import-exception: the compiler emits this module into a per-test temporary directory and the cache-busting URL proves the generated artifact itself is executable.
      const constructorModule = await import(`${pathToFileURL(constructorPath).href}?test=${Date.now()}`) as { createConstructor(): (runtime: unknown) => Promise<unknown> };
      // static-import-exception: the paired generated validator is likewise available only at the runtime-created artifact path.
      const validatorModule = await import(`${pathToFileURL(validatorPath).href}?test=${Date.now()}`) as { createValidator(): (candidate: unknown) => boolean };
      const implementation = await constructorModule.createConstructor()({
        credentials: { accessToken: 'runtime-secret-value' },
        configuration: { endpoint: 'https://transformer.example.test/v1' },
        postgres: { catalog: { database: 'catalog', sql: { unsafe: async () => [] } } },
      });
      expect(validatorModule.createValidator()(implementation)).toBe(true);
      expect(await (implementation as Transformer).transform('document')).toBe('20:https://transformer.example.test/v1:document');
      expect(await readFile(constructorPath, 'utf8')).not.toContain('runtime-secret-value');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

function privateProviderGraph(): ApplicationGraph {
  const application = app('private-provider-runtime', {
    namespace: 'documents-system',
    spec: type({ profile: "'starter' | 'dedicated' | 'external'" }),
    status: type({ ready: 'boolean' }),
  });
  application.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter',
    application: 'private-provider-runtime',
    subject: 'worker',
    audience: ['private-provider-runtime'],
    catalogRevision: 'catalog-v1',
    authorityRevision: 'authority-v1',
  }));
  const records = pgTable('private_provider_records', { id: text('id').primaryKey() });
  const primaryDatabase = application.database.postgres('primary', { schema: { records } });
  application.model(records, { name: 'PrivateProviderRecord', database: primaryDatabase });
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({
    provision: false,
    namespace: 'documents-system',
    hostPort: 'hatchet:7070',
    apiUrl: 'http://hatchet:8080',
    workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'hatchet-worker', namespace: 'documents-system' },
  }));
  const Provider = defineApplicationProvider<Transformer>({
    interface: 'TransformerFixture', version: 'v1', accepts: isTransformer,
  }).named('primary');
  const Catalog = TransactionalDatabase.named('catalog');
  const profile = application.profile(application.installation.spec, 'profile');
  profile.provide(Catalog)
    .starter(() => TransactionalDatabase.postgres({ name: 'starter-catalog', namespace: 'documents-system' }))
    .dedicated(() => TransactionalDatabase.postgres({ name: 'dedicated-catalog', namespace: 'documents-system' }))
    .external(() => TransactionalDatabase.postgres({ name: 'external-catalog', namespace: 'documents-system' }))
    .exhaustive();
  const catalog = application.inject(Catalog);
  const providerSelection = profile.provide(Provider);
  const make = (variant: string) => defineApplicationProviderRuntime(Provider, {
    implementation: 'remote',
    validate: isTransformer,
    credentials: { accessToken: { secret: { apiVersion: 'v1', kind: 'Secret', name: `transformer-${variant}`, namespace: 'documents-system' }, key: 'token' } },
    configuration: { endpoint: config.env.url(`TRANSFORMER_${variant.toUpperCase()}_ENDPOINT`, {
      kubernetes: { configMapKeyRef: {
        name: `transformer-${variant}`, key: 'endpoint', namespace: 'documents-system',
      } },
    }) },
    parameters: { policy: { prefix: '/records' } },
    postgres: { catalog },
    construct: async (runtime) => ({
      kind: 'remote' as const,
      transform: async (input: string) => {
      await runtime.postgres.catalog.sql.unsafe('select 1');
        return `${runtime.credentials.accessToken.length}:${runtime.configuration.endpoint}:${input}`;
      },
    }),
  });
  providerSelection.starter(() => make('starter')).dedicated(() => make('dedicated')).external(() => make('external')).exhaustive();
  const transform = privateProviderOperation<Transformer, [string], Promise<string>>(
    application.inject(Provider),
    'transform',
  );
  const http = application.http('private-transformer');
  http.post('transform', '/transform', {
    input: type({ value: 'string' }),
    output: type({ value: 'string' }),
    __generatedBindings: { transform },
  }, async ({ input }) => ({ value: await transform(input.value) })).public();
  application.workflow('documents.transform.v1', {
    input: type({ value: 'string' }), output: type({ value: 'string' }),
  }, { retries: 1, worker: { group: 'transformer', replicas: 1, taskSlots: 2 } }, async (input) => ({ value: input.value }));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected graph.');
  const mutable = structuredClone(graph);
  const provider = mutable.nodes.find((node) => node.kind === 'provider' && node.interface === 'TransformerFixture');
  const handler = mutable.nodes.find((node) => node.kind === 'taskHandler');
  if (provider?.kind !== 'provider' || handler?.kind !== 'taskHandler') throw new Error('Expected provider and handler.');
  (handler as unknown as { providerBindings: unknown }).providerBindings = [{
    identifier: 'transform',
    provider: { interface: provider.interface, nodeId: provider.id },
    projection: 'binding',
    privateRuntime: true,
    operation: { member: 'transform' },
  }];
  (handler as unknown as { handlerSource: string }).handlerSource = 'async (input) => ({ value: await transform(input.value) })';
  return mutable;
}

function contractFor(graph: ApplicationGraph) {
  const worker = graph.nodes.find((node): node is ApplicationWorkflowWorkerNode => node.kind === 'workflowWorker');
  if (!worker) throw new Error('Expected worker.');
  return workflowContract(graph, worker);
}

function privateProfile(graph: ApplicationGraph): {
  branches: Array<{ variant: string; privateRuntime?: {
    credentials: Array<{ secret: { namespace?: string } }>;
    configuration?: Array<{ kubernetes?: { configMapKeyRef: { namespace?: string } } }>;
  } }>;
} {
  const provider = graph.nodes.find((node) => node.kind === 'provider' && node.interface === 'TransformerFixture');
  if (provider?.kind !== 'provider') throw new Error('Expected provider.');
  return provider.config?.profile as never;
}
