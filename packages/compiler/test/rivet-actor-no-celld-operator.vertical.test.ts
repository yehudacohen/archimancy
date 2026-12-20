import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { actor, app, applicationGraphFor } from '@archimancy/archimancy';
import type { ApplicationGraph, ApplicationProviderNode, JsonObject } from '@archimancy/core';
import { type } from 'arktype';
import { afterAll, describe, expect, it } from 'vitest';
import { applicationRequiresCelldArtifact } from '../src/application-deployment-graph.js';
import { requiresOwnedCelldOperator } from '../src/pipeline/celld-operator-requirement.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

const directories: string[] = [];
afterAll(async () => {
  await Promise.all(directories.map((directory) => rm(directory, { recursive: true, force: true })));
});

function graphWithActorAndRuntime(provider?: ApplicationProviderNode): ApplicationGraph {
  const application = app('neutral-actors', { namespace: 'neutral-actors' });
  const session = application.actor('session', {
    key: type('string > 0'),
    state: type({ count: 'number.integer' }),
    protocol: {
      bump: actor.command({
        input: type({ delta: 'number.integer' }),
        output: type({ count: 'number.integer' }),
      }),
    },
  });
  session.on.initialize(() => ({ count: 0 }));
  session.on.bump(async (turn, input) => {
    const current = await turn.state();
    const count = current.count + input.delta;
    await turn.setState({ count });
    return { count };
  });
  const base = applicationGraphFor(application.composition);
  if (!base) throw new Error('Expected ApplicationGraph for neutral-actors.');
  const nodesWithoutActorRuntime = base.nodes.filter(
    (node) => !(node.kind === 'provider' && node.interface === 'ActorRuntime'),
  );
  return {
    ...base,
    nodes: provider ? [...nodesWithoutActorRuntime, provider] : nodesWithoutActorRuntime,
  };
}

const rivetActorConfig: JsonObject = {
  actorRuntime: {
    kind: 'rivet-actors',
    endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
    namespace: 'neutral-staging',
    pool: 'actors',
  },
};

const rivetActorProvider: ApplicationProviderNode = {
  id: 'provider.actor-runtime',
  kind: 'provider',
  name: 'ActorRuntime',
  stability: 'stable',
  interface: 'ActorRuntime',
  implementation: 'rivet-actors',
  config: rivetActorConfig,
};

const localActorProvider: ApplicationProviderNode = {
  id: 'provider.actor-runtime',
  kind: 'provider',
  name: 'ActorRuntime',
  stability: 'stable',
  interface: 'ActorRuntime',
  implementation: 'deterministic-local-actors',
  config: { actorRuntime: { kind: 'deterministic-local-actors' } },
};

const targetSelectedRivetProvider: ApplicationProviderNode = {
  id: 'provider.actor-runtime',
  kind: 'provider',
  name: 'ActorRuntime',
  stability: 'stable',
  interface: 'ActorRuntime',
  implementation: 'application-target-provider-selection',
  config: {
    targetSelection: {
      targets: {
        local: { implementation: 'deterministic-local-actors', config: {} },
        kubernetes: { implementation: 'rivet-actors', config: rivetActorConfig },
      },
    },
  },
};

const ownedCelldProvider: ApplicationProviderNode = {
  id: 'provider.actor-runtime',
  kind: 'provider',
  name: 'ActorRuntime',
  stability: 'stable',
  interface: 'ActorRuntime',
  implementation: 'celld-actors',
  config: { actorRuntime: { kind: 'celld-actors' } },
};

const externalCelldProvider: ApplicationProviderNode = {
  id: 'provider.actor-runtime',
  kind: 'provider',
  name: 'ActorRuntime',
  stability: 'stable',
  interface: 'ActorRuntime',
  implementation: 'celld-actors',
  config: {
    actorRuntime: {
      kind: 'celld-actors',
      operator: { implementation: { kind: 'external-celld-operator' } },
    },
  },
};

const rivetActorEntry = `
import { ActorRuntime, Database, EventLog, IdentityProvider, TransactionalDatabase, actor, app } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('neutral-rivet-actors', {
  namespace: 'neutral-rivet-actors',
});

application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter',
  application: 'neutral-rivet-actors',
  subject: 'operator',
  audience: ['neutral-rivet-actors'],
  catalogRevision: 'catalog-v1',
  authorityRevision: 'authority-v1',
}));
application.provide(TransactionalDatabase, Database.postgres({
  name: 'neutral-rivet-actors',
  clusterName: 'neutral-rivet-actors-db',
  namespace: 'neutral-rivet-actors',
  database: 'neutral_rivet_actors',
}));

const notes = pgTable('neutral_notes', { id: text('id').primaryKey() });
const database = application.database.postgres('main', { schema: { notes }, migrations: { path: './migrations' } });
application.model(notes, { name: 'Note', database });

const rivetActors = ActorRuntime.rivet({
  endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
  namespace: 'neutral-staging',
  pool: 'actors',
  token: {
    secret: { apiVersion: 'v1', kind: 'Secret', name: 'rivet-token', namespace: 'neutral-rivet-actors' },
    key: 'token',
  },
});

application.provide(ActorRuntime, rivetActors);
application.provide(EventLog, EventLog.rivet({
  actorRuntime: rivetActors,
  stream: 'NEUTRAL_EVENTS',
  pool: 'events',
}));

const session = application.actor('session-coordinator', {
  key: type('string > 0'),
  state: type({ count: 'number.integer' }),
  protocol: {
    bump: actor.command({
      input: type({ delta: 'number.integer' }),
      output: type({ count: 'number.integer' }),
    }),
  },
});

session.on.initialize(() => ({ count: 0 }));
session.on.bump(async (turn, input) => {
  const current = await turn.state();
  const count = current.count + input.delta;
  await turn.setState({ count });
  return { count };
});

export const ping = application.http('api', { port: 3000 }).post(
  'ping',
  '/ping',
  {
    input: type({ message: 'string' }),
    output: type({ ok: 'true', count: 'number.integer' }),
  },
  async () => {
    const result = await session.ref('main').bump({ delta: 1 });
    return { ok: true, count: result.count };
  },
).public();

export const neutralRivetActors = application.composition;
`;

describe('requiresOwnedCelldOperator and Rivet actor compilation', () => {
  it('requires an owned celld operator only for implicit defaults or non-external celld-actors providers', () => {
    expect(requiresOwnedCelldOperator(graphWithActorAndRuntime())).toBe(true);
    expect(applicationRequiresCelldArtifact(graphWithActorAndRuntime())).toBe(false);

    expect(requiresOwnedCelldOperator(graphWithActorAndRuntime(rivetActorProvider))).toBe(false);
    expect(applicationRequiresCelldArtifact(graphWithActorAndRuntime(rivetActorProvider))).toBe(false);

    expect(requiresOwnedCelldOperator(graphWithActorAndRuntime(localActorProvider))).toBe(false);
    expect(applicationRequiresCelldArtifact(graphWithActorAndRuntime(localActorProvider))).toBe(false);

    expect(requiresOwnedCelldOperator(graphWithActorAndRuntime(targetSelectedRivetProvider))).toBe(false);
    expect(applicationRequiresCelldArtifact(graphWithActorAndRuntime(targetSelectedRivetProvider))).toBe(false);

    expect(requiresOwnedCelldOperator(graphWithActorAndRuntime(ownedCelldProvider))).toBe(true);
    expect(applicationRequiresCelldArtifact(graphWithActorAndRuntime(ownedCelldProvider))).toBe(true);

    expect(requiresOwnedCelldOperator(graphWithActorAndRuntime(externalCelldProvider))).toBe(false);
    expect(applicationRequiresCelldArtifact(graphWithActorAndRuntime(externalCelldProvider))).toBe(true);
  });

  it('compiles an actor application with ActorRuntime.rivet without emitting an orphan archimancy-celld-operator artifact', async () => {
    const directory = await mkdtemp(join(process.cwd(), '.tmp-archimancy-rivet-actor-no-celld-'));
    directories.push(directory);
    await mkdir(join(directory, 'migrations'));
    await writeFile(join(directory, 'migrations', '0000_neutral_notes.sql'), 'create table neutral_notes (id text primary key);\n');
    const entrypoint = join(directory, 'entrypoint.ts');
    await writeFile(entrypoint, rivetActorEntry);

    const compiled = await compileTypeKroComposition({
      entrypoint,
      compositionName: 'neutralRivetActors',
      outDir: join(directory, 'dist'),
      executionTarget: 'kubernetes',
      runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1',
      adapter: 'wasmComponent',
      portability: {
        deterministicBuild: true,
        allowEnvironmentAccess: false,
        allowFilesystemAccess: false,
        allowNetworkAccess: false,
        allowedHostImports: [],
        sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false },
      },
    });
    expect(compiled.ok, compiled.ok ? undefined : compiled.error.message).toBe(true);
    if (!compiled.ok) return;

    expect(
      compiled.value.operatorCompiles.some((item) => item.manifest.metadata.name === 'archimancy-celld-operator'),
    ).toBe(false);
    expect(
      compiled.value.artifacts.manifest.spec.operators.some((item) => item.name === 'archimancy-celld-operator'),
    ).toBe(false);
    expect(
      JSON.stringify(compiled.value.artifacts.resources),
    ).not.toContain('archimancy-celld-operator');
  }, 120_000);
});
