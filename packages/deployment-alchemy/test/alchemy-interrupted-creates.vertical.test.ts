// typecast-file-boundary: the test declares neutral Alchemy resources and seeds raw state rows.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Plan from 'alchemy/Plan';
import * as Provider from 'alchemy/Provider';
import { type Resource as AlchemyResource, Resource } from 'alchemy/Resource';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fillMissing, repairApplicationAlchemyInterruptedCreates } from '../src/alchemy-interrupted-creates.js';
import { runApplicationAlchemyEffect } from '../src/runtime.js';
import { applicationAlchemyState, applicationAlchemyStateService } from '../src/state.js';

vi.mock('alchemy/AlchemyContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports; load Layer here to avoid an uninitialized namespace.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, { dotAlchemy: 'inert-interrupted-creates', dev: false, adopt: false }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({
  loadConfigProvider: () => { throw new Error('Ambient configuration must not be loaded'); },
}));

// A parent and a child whose identity includes the parent's output, like an
// EKS node group and its cluster. The child's read fails, as an SDK schema
// does, when the parent's name is missing from its props.
type Parent = AlchemyResource<'Test.Parent', { readonly name: string }, { readonly parentName: string }>;
type Child = AlchemyResource<'Test.Child', { readonly parentName: string; readonly name: string }, { readonly childArn: string }>;
const Parent = Resource<Parent>('Test.Parent');
const Child = Resource<Child>('Test.Child');
class MissingInput extends Data.TaggedError('ParseError')<{ readonly message: string }> {}

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const stackName = 'interrupted-creates';
const stage = 'test';

function harness(cloud: { readonly parents: Set<string>; readonly children: Set<string> }, parentReadable = true) {
  const reads: string[] = [];
  const providers = Layer.mergeAll(
    Provider.succeed(Parent, {
      version: 1,
      list: () => Effect.succeed([]),
      ...(parentReadable ? { read: ({ olds }: { readonly olds: { readonly name: string } }) => Effect.sync(() => { reads.push(`parent ${olds.name}`); return cloud.parents.has(olds.name) ? { parentName: olds.name } : undefined; }) } : {}),
      reconcile: ({ news }) => Effect.succeed({ parentName: news.name }),
      delete: () => Effect.void,
    }),
    Provider.succeed(Child, {
      version: 1,
      list: () => Effect.succeed([]),
      read: ({ olds }) => typeof olds.parentName !== 'string'
        ? Effect.fail(new MissingInput({ message: 'Expected string at ["parentName"]' }))
        : Effect.sync(() => {
          reads.push(`child ${olds.parentName}/${olds.name}`);
          return cloud.children.has(`${olds.parentName}/${olds.name}`) ? { childArn: `arn:${olds.parentName}/${olds.name}` } : undefined;
        }),
      reconcile: ({ news }) => Effect.succeed({ childArn: `arn:${news.parentName}/${news.name}` }),
      delete: () => Effect.void,
    }),
  );
  return { providers, reads };
}

async function scenario(input: { readonly parent: 'created' | 'creating'; readonly cloud: { readonly parents: string[]; readonly children: string[] }; readonly parentReadable?: boolean }) {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-interrupted-creates-'));
  roots.push(root);
  const cloud = { parents: new Set(input.cloud.parents), children: new Set(input.cloud.children) };
  const { providers, reads } = harness(cloud, input.parentReadable ?? true);
  const state = applicationAlchemyState({ root });
  const service = applicationAlchemyStateService({ root });
  const row = (fqn: string, resourceType: string, props: Record<string, unknown>, attr?: Record<string, unknown>) => ({
    resourceType, namespace: undefined, fqn, logicalId: fqn, instanceId: `instance-${fqn}`, providerVersion: 1,
    status: attr ? 'created' : 'creating', downstream: [], bindings: [], props, ...(attr ? { attr } : {}), removalPolicy: 'destroy',
  });
  await Effect.runPromise(service.set({ stack: stackName, stage, fqn: 'parent', value: (input.parent === 'created'
    ? row('parent', 'Test.Parent', { name: 'p1' }, { parentName: 'p1' })
    : row('parent', 'Test.Parent', { name: 'p1' })) as never }));
  // Alchemy committed the child before the parent's output existed, so its parentName was stripped.
  await Effect.runPromise(service.set({ stack: stackName, stage, fqn: 'child', value: row('child', 'Test.Child', { name: 'c1' }) as never }));
  const run = <A>(body: (compiled: never) => Effect.Effect<A, unknown, never>) => runApplicationAlchemyEffect<A>(Effect.gen(function* () {
    const compiled = yield* Stack(stackName, { providers, state } as never, Effect.gen(function* () {
      const parent = yield* Parent('parent', { name: 'p1' });
      yield* Child('child', { parentName: parent.parentName, name: 'c1' });
    }) as never);
    return yield* body(compiled as never).pipe(Effect.provide(Layer.succeedContext((compiled as unknown as { services: never }).services)));
  }).pipe(Effect.provideService(Stage, stage)) as never, { state, configuration: ConfigProvider.fromUnknown({}) });
  const plan = () => run((compiled) => Plan.make(compiled) as never) as Promise<{ readonly resources: Readonly<Record<string, { readonly action: string; readonly state?: { readonly attr?: unknown } }>> }>;
  const repair = () => run((compiled) => repairApplicationAlchemyInterruptedCreates(compiled) as never) as Promise<readonly { readonly fqn: string; readonly action: string }[]>;
  const record = (fqn: string) => Effect.runPromise(service.get({ stack: stackName, stage, fqn })) as Promise<{ readonly props?: Record<string, unknown>; readonly attr?: unknown } | undefined>;
  return { plan, repair, record, reads };
}

describe('interrupted Alchemy creates are repaired before a plan', () => {
  test('a stripped input makes the plan fail, until the repair adopts the resource that was created', async () => {
    const { plan, repair, record, reads } = await scenario({ parent: 'created', cloud: { parents: ['p1'], children: ['p1/c1'] } });
    // Alchemy's own recovery read gets the stripped props and stops the plan.
    await expect(plan()).rejects.toThrow(/parentName/u);
    expect(await repair()).toEqual([{ fqn: 'child', resourceType: 'Test.Child', action: 'adopted' }]);
    expect(reads).toEqual(['child p1/c1']);
    expect(await record('child')).toMatchObject({ props: { parentName: 'p1', name: 'c1' }, attr: { childArn: 'arn:p1/c1' } });
    // The create continues against the existing resource.
    const planned = await plan();
    expect(planned.resources.child).toMatchObject({ action: 'create', state: { attr: { childArn: 'arn:p1/c1' } } });
    // A second repair finds nothing to do.
    expect(await repair()).toEqual([]);
  });

  test('a record is dropped when the provider reads nothing, and the plan creates the resource', async () => {
    const { plan, repair, record } = await scenario({ parent: 'created', cloud: { parents: ['p1'], children: [] } });
    expect(await repair()).toEqual([{ fqn: 'child', resourceType: 'Test.Child', action: 'absent' }]);
    expect(await record('child')).toBeUndefined();
    expect((await plan()).resources.child?.action).toBe('create');
  });

  test('when the upstream is read as absent, the dependent create never ran and is dropped without a read', async () => {
    const { plan, repair, record, reads } = await scenario({ parent: 'creating', cloud: { parents: [], children: [] } });
    expect(await repair()).toEqual([
      { fqn: 'parent', resourceType: 'Test.Parent', action: 'absent' },
      { fqn: 'child', resourceType: 'Test.Child', action: 'never-started' },
    ]);
    expect(reads).toEqual(['parent p1']);
    expect([await record('parent'), await record('child')]).toEqual([undefined, undefined]);
    const planned = await plan();
    expect([planned.resources.parent?.action, planned.resources.child?.action]).toEqual(['create', 'create']);
  });

  test('when the upstream is adopted, its attributes complete the dependent before it is read', async () => {
    const { repair, record } = await scenario({ parent: 'creating', cloud: { parents: ['p1'], children: ['p1/c1'] } });
    expect((await repair()).map(({ fqn, action }) => `${fqn} ${action}`)).toEqual(['parent adopted', 'child adopted']);
    expect(await record('child')).toMatchObject({ attr: { childArn: 'arn:p1/c1' } });
  });

  test('a dependent of a record that cannot be read is left unchanged for Alchemy, not refused', async () => {
    const { repair, record, reads } = await scenario({ parent: 'creating', parentReadable: false, cloud: { parents: ['p1'], children: ['p1/c1'] } });
    expect((await repair()).map(({ fqn, action }) => `${fqn} ${action}`)).toEqual(['parent repaired', 'child left']);
    expect(reads).toEqual([]);
    expect(await record('child')).toMatchObject({ props: { name: 'c1' } });
    expect((await record('child'))?.attr).toBeUndefined();
  });

  test('only missing inputs are filled; persisted values are kept', () => {
    expect(fillMissing({ name: 'kept', list: [null, 'b'], nested: {} }, { name: 'declared', parentName: 'p', list: ['a', 'x'], nested: { id: 1 } }))
      .toEqual({ name: 'kept', parentName: 'p', list: ['a', 'b'], nested: { id: 1 } });
  });
});
