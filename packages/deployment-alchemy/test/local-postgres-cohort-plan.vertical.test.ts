import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Container } from 'alchemy/Docker/Container';
import { Providers } from 'alchemy/Docker/Providers';
import { Volume } from 'alchemy/Docker/Volume';
import * as Plan from 'alchemy/Plan';
import * as Provider from 'alchemy/Provider';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import type { CreatedResourceState } from 'alchemy/State/ResourceState';
import { ConfigError } from 'effect/Config';
import * as ConfigProvider from 'effect/ConfigProvider';
import { SourceError } from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { afterEach, expect, it, vi } from 'vitest';
import { localPostgresBootstrapScript } from '../src/local-postgres-bootstrap.js';
import { type ApplicationLocalPostgresResourceInput, applicationLocalPostgresCohortResourcesFromPlan,
  applicationLocalPostgresResourcePlan, applicationLocalPostgresResourceProps,
  applicationLocalPostgresResourcesFromPlan } from '../src/local-postgres-resources.js';
import { runApplicationAlchemyEffect } from '../src/runtime.js';
import { ApplicationJetStreamStream } from '../src/jetstream-stream.js';
import { applicationLocalJetStreamResourcesFromPlan } from '../src/local-jetstream-resources.js';
import { applicationLocalJetStreamResourcePlan } from '../../deployment-compiler/src/local-jetstream-contribution.js';
import { applicationLocalFixedCapacityProviders } from '../src/local-fixed-capacity-resources.js';
import { applicationAlchemyState, applicationAlchemyStateService } from '../src/state.js';

vi.mock('alchemy/AlchemyContext', async importOriginal => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports; load Layer here to avoid an uninitialized namespace.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, {
    dotAlchemy: 'inert-cohort-plan', dev: false, adopt: false,
  }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({
  loadConfigProvider: () => { throw new Error('Ambient configuration must not be loaded'); },
}));

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const stackName = 'native-cohort-fixture', stage = 'resources';
const streamProvider = Provider.succeed(ApplicationJetStreamStream, { list: () => Effect.succeed([]), diff: () => Effect.undefined,
  reconcile: () => Effect.die('Plan-only control must not apply a stream'), delete: () => Effect.die('No stream deletion authority') });
const providers = Layer.effect(Providers, Provider.collection([Volume, Container, ApplicationJetStreamStream])).pipe(
  Layer.provide(Layer.mergeAll(
    Provider.succeed(Volume, { list: () => Effect.succeed([]), diff: () => Effect.undefined,
      reconcile: () => Effect.die('Plan-only control must not apply a volume'), delete: () => Effect.die('No deletion authority') }),
    Provider.succeed(Container, { list: () => Effect.succeed([]), diff: () => Effect.undefined,
      reconcile: () => Effect.die('Plan-only control must not apply a container'), delete: () => Effect.die('No deletion authority') }),
    streamProvider,
  )),
  Layer.provideMerge(streamProvider),
  Layer.provideMerge(applicationLocalFixedCapacityProviders({ allocations: [],
    lease: { epoch: 1, assertCurrent: async () => { throw new Error('Plan-only fixture has no effect lease'); },
      readRecord: async () => { throw new Error('Plan-only fixture has no state authority'); },
      commitRecord: async () => { throw new Error('Plan-only fixture has no write authority'); } },
    commandScope: { assertCurrent: async () => {}, signal: new AbortController().signal } }).providers),
);

function descriptor(root: string, index: number): ApplicationLocalPostgresResourceInput {
  const directory = join(root, `artifacts-${index}`);
  return { implementationId: `db-${index}`, context: 'inert-context',
    containerName: `inert-db-${index}`, volumeName: `inert-data-${index}`,
    image: `postgres@sha256:${'a'.repeat(64)}`, port: 23450 + index,
    credentialFile: join(directory, 'administrator-password'),
    runtimeBootstrap: { credentialFile: join(directory, 'runtime-password'), scriptFile: join(directory, 'runtime-bootstrap.sh') } };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-cohort-plan-')); roots.push(root);
  const resources = [descriptor(root, 0), descriptor(root, 1)];
  for (const [index, resource] of resources.entries()) {
    const bootstrap = resource.runtimeBootstrap;
    if (!bootstrap) throw new Error('Missing fixture bootstrap');
    await mkdir(join(root, `artifacts-${index}`), { mode: 0o700 });
    // Owned inert markers, not real credentials; production planning reads
    // only their metadata and the exact nonsecret bootstrap script.
    await writeFile(resource.credentialFile, 'inert-administrator', { mode: 0o600 });
    await writeFile(bootstrap.credentialFile, 'inert-runtime', { mode: 0o600 });
    await writeFile(bootstrap.scriptFile, localPostgresBootstrapScript('archimancy_runtime'), { mode: 0o600 });
  }
  const first = resources[0]; if (!first) throw new Error('Missing first fixture');
  const old: CreatedResourceState = { resourceType: Container.Type, namespace: undefined,
    fqn: `${first.implementationId}.container`, logicalId: `${first.implementationId}.container`,
    instanceId: 'original-container', providerVersion: 1, status: 'created', downstream: [], bindings: [],
    props: applicationLocalPostgresResourceProps(first).container,
    attr: { id: 'b'.repeat(64), name: first.containerName, image: first.image } };
  await Effect.runPromise(applicationAlchemyStateService({ root }).set({ stack: stackName, stage, fqn: old.fqn, value: old }));
  return { root, resources, old };
}

async function makePlan<A>(root: string, declaration: Effect.Effect<A, unknown, Providers | Layer.Success<typeof providers>>) {
  const state = applicationAlchemyState({ root });
  return runApplicationAlchemyEffect(Effect.gen(function* () {
    const compiled = yield* Stack(stackName, { providers, state }, declaration.pipe(
      Effect.mapError(() => new ConfigError(new SourceError({ message: 'Inert artifact metadata invalid' }))),
    ));
    return yield* Plan.make(compiled).pipe(Effect.provide(Layer.succeedContext(compiled.services)));
  }).pipe(Effect.provideService(Stage, stage)), { state, configuration: ConfigProvider.fromUnknown({}) });
}

it('demonstrates that a sibling-only desired root schedules the earlier native container for deletion', async () => {
  const { root, resources, old } = await fixture();
  const second = resources[1]; if (!second) throw new Error('Missing second fixture');
  const plan = await makePlan(root, applicationLocalPostgresResourcesFromPlan(applicationLocalPostgresResourcePlan(second)));
  expect(plan.deletions[old.fqn]?.action).toBe('delete');
  expect(plan.deletions[old.fqn]?.state.attr).toEqual(old.attr);
});

it('keeps both native siblings in the real Alchemy desired graph without orphan deletion', async () => {
  const { root, resources, old } = await fixture();
  const plans = resources.map(applicationLocalPostgresResourcePlan);
  const declaration = applicationLocalPostgresCohortResourcesFromPlan(plans);
  // Caller mutations cannot alter an already prepared cohort declaration.
  plans.length = 0;
  const plan = await makePlan(root, declaration);
  expect(Object.keys(plan.resources).sort()).toEqual(['db-0.container', 'db-0.data', 'db-1.container', 'db-1.data']);
  expect(plan.deletions[old.fqn]).toBeUndefined();
  expect(Object.keys(plan.deletions)).toHaveLength(0);
});

it('rejects empty, duplicate logical and duplicate physical cohort identities before artifact reads', () => {
  const first = descriptor('/private/inert-not-created', 0);
  const plan = applicationLocalPostgresResourcePlan(first);
  expect(() => applicationLocalPostgresCohortResourcesFromPlan([])).toThrow('LOCAL_POSTGRES_COHORT_EMPTY');
  expect(() => applicationLocalPostgresCohortResourcesFromPlan([plan, plan])).toThrow('LOCAL_POSTGRES_COHORT_IDENTITY_DUPLICATE');
  const second = applicationLocalPostgresResourcePlan({ ...descriptor('/private/inert-not-created', 1), volumeName: first.volumeName });
  expect(() => applicationLocalPostgresCohortResourcesFromPlan([plan, second])).toThrow('LOCAL_POSTGRES_COHORT_PHYSICAL_CLAIM_DUPLICATE');
});

it('places PostgreSQL and the managed server/stream in one real Alchemy plan with native dependencies', async () => {
  const { root, resources, old } = await fixture();
  const events = applicationLocalJetStreamResourcePlan({ implementationId: 'events', configurationDigest: `sha256:${'c'.repeat(64)}`,
    context: 'inert-context', image: `nats@sha256:${'a'.repeat(64)}`, containerName: 'inert-events',
    volumeName: 'inert-events-data', port: 24222,
  }, { stream: 'EVENTS', subjectPrefix: 'app.events', streamRetentionPolicy: 'delete' });
  const plan = await makePlan(root, Effect.gen(function* () {
    const databases = yield* applicationLocalPostgresCohortResourcesFromPlan(resources.map(applicationLocalPostgresResourcePlan));
    const transport = yield* applicationLocalJetStreamResourcesFromPlan(events);
    return { databases, transport };
  }));
  expect(Object.keys(plan.resources).sort()).toEqual([
    'db-0.container', 'db-0.data', 'db-1.container', 'db-1.data', 'events.container', 'events.data', 'events.stream',
  ]);
  expect(plan.resources['events.data']?.downstream).toContain('events.container');
  expect(plan.resources['events.container']?.downstream).toContain('events.stream');
  expect(plan.deletions[old.fqn]).toBeUndefined();
});
