// typecast-file-boundary: synthetic graph fixture injects a long-lived stream node to test retention capping.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ActorRuntime, app, applicationGraphFor, EventLog, ObjectStorage } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';

const token = { secret: { apiVersion: 'v1', kind: 'Secret', name: 'rivet-token', namespace: 'demo-ns' }, key: 'token' } as const;

describe('command processor bookkeeping archive & compaction wiring', { timeout: 60_000 }, () => {
  it('wires S3 ObjectStorage env, NetworkPolicy egress, archive-before-drop, and model_changes compaction into command processors', async () => {
    const application = app('bookkeeping-archive-demo', { namespace: 'demo-ns' });
    const actors = ActorRuntime.rivet({ endpoint: 'http://rivet.demo-ns.svc.cluster.local:6420', token });
    application.provide(ActorRuntime, actors);
    application.provide(EventLog, EventLog.rivet({ actorRuntime: actors, stream: 'ITEMS' }));
    application.provide(ObjectStorage, {
      kind: 's3',
      bucket: 'demo-objects-bucket',
      region: 'us-east-1',
      prefix: 'staging',
    });
    const items = pgTable('archive_items', { id: text('id').primaryKey() });
    const database = application.database.postgres('items', { schema: { items } });
    const Item = application.model(items, { name: 'ArchiveItem', database });
    Item.create.beforeCommit({ history: true }, async function beforeCommit() {});
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected processor graph.');

    const root = await mkdtemp(join(tmpdir(), 'archimancy-proc-archive-'));
    try {
      const [artifact] = await emitGeneratedApplicationProcessors({
        graph,
        outDir: root,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      if (!artifact) throw new Error('expected one processor artifact');

      const deployment = artifact.resources.find(resource => resource.kind === 'Deployment');
      const deploymentSpec = JSON.stringify(deployment?.spec);
      expect(deploymentSpec).toContain('"name":"ARCHIMANCY_OBJECT_STORAGE_BUCKET","value":"demo-objects-bucket"');
      expect(deploymentSpec).toContain('"name":"ARCHIMANCY_OBJECT_STORAGE_REGION","value":"us-east-1"');
      expect(deploymentSpec).toContain('"name":"ARCHIMANCY_OBJECT_STORAGE_PREFIX","value":"staging"');

      const networkPolicy = artifact.resources.find(resource => resource.kind === 'NetworkPolicy');
      const policySpec = JSON.stringify(networkPolicy?.spec);
      expect(policySpec).toContain('"port":443');
      expect(policySpec).toContain('"port":80');

      const generated = await readFile(join(dirname(artifact.sourcePath), 'processor.generated.ts'), 'utf8');
      expect(generated).toContain('resolveBookkeepingArchiveFromEnvironment');
      expect(generated).toContain('archivePostgresCommandBookkeepingPartitions');
      expect(generated).toContain('onPartitionArchived: async () =>');
      expect(generated).toContain('daysAhead: 0');
      expect(generated).toContain('requireArchive: Boolean(bookkeepingArchive)');
      expect(generated).toContain('compactPostgresModelChangesToFrontier');
      expect(generated).toContain('declaredProcessors:');
      expect(generated).toContain('2 * 60 * 60');
      expect(generated).toContain('"replayWindowSeconds":86400');
      expect(generated).toContain('"auditWindowSeconds":86400');
      expect(generated).toContain('"publishedOutboxWindowSeconds":43200');
      expect(generated).toContain('"publicStreamWindowSeconds":86400');
      expect(generated).toContain('applicationPostgresProcessPoolMax()');
      expect(generated).toContain('const maxConcurrentMaintenanceLanes = processorPoolMax <= 3 ? 1 : processorPoolMax <= 5 ? 2 : 3;');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('caps hot PostgreSQL publicStreamWindowSeconds at 24h when ObjectStorage cold archival is enabled even if a stream declares 30d retention', async () => {
    const application = app('signal-retention-demo', { namespace: 'demo-ns' });
    const actors = ActorRuntime.rivet({ endpoint: 'http://rivet.demo-ns.svc.cluster.local:6420', token });
    application.provide(ActorRuntime, actors);
    application.provide(EventLog, EventLog.rivet({ actorRuntime: actors, stream: 'ITEMS' }));
    application.provide(ObjectStorage, {
      kind: 's3',
      bucket: 'demo-objects-bucket',
      region: 'us-east-1',
    });
    const items = pgTable('signal_items', { id: text('id').primaryKey() });
    const database = application.database.postgres('items', { schema: { items } });
    const Item = application.model(items, { name: 'SignalItem', database });
    Item.create.beforeCommit({ history: true }, async function beforeCommit() {});
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected processor graph.');
    // Inject a 30-day stream node (as signal streams declare) to verify hot OLTP retention stays capped at 24h.
    const graphWithLongStream = {
      ...graph,
      nodes: [
        ...graph.nodes,
        {
          id: 'stream.long-lived-signal',
          kind: 'stream',
          name: 'long-lived-signal',
          version: 'v1',
          authority: 'postgres-outbox',
          delivery: 'at-least-once',
          replay: 'supported',
          retention: { maxAgeSeconds: 30 * 24 * 60 * 60 },
          partitioning: 'declared',
          compatibility: 'versioned-schema',
          authorization: 'application-defined',
          database: { name: 'items', provider: 'postgres', connectionEnvName: 'DB_URL' },
          partitionSource: '() => "p"',
          authorizationSource: '() => false',
          payload: { name: 'signal', version: 'v1', jsonSchema: { type: 'object' } },
        } as unknown as (typeof graph.nodes)[number],
      ],
    };

    const root = await mkdtemp(join(tmpdir(), 'archimancy-proc-stream-cap-'));
    try {
      const [artifact] = await emitGeneratedApplicationProcessors({
        graph: graphWithLongStream,
        outDir: root,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      if (!artifact) throw new Error('expected one processor artifact');
      const generated = await readFile(join(dirname(artifact.sourcePath), 'processor.generated.ts'), 'utf8');
      expect(generated).toContain('"publicStreamWindowSeconds":86400');
      expect(generated).toContain('applicationPostgresProcessPoolMax()');
      expect(generated).toContain('const maxConcurrentMaintenanceLanes = processorPoolMax <= 3 ? 1 : processorPoolMax <= 5 ? 2 : 3;');
      expect(generated).not.toContain('2592000');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('decouples relay, positioning, maintenance, and observation phases so one failing phase never starves the others', async () => {
    const application = app('decoupled-phases-demo', { namespace: 'demo-ns' });
    const actors = ActorRuntime.rivet({ endpoint: 'http://rivet.demo-ns.svc.cluster.local:6420', token });
    application.provide(ActorRuntime, actors);
    application.provide(EventLog, EventLog.rivet({ actorRuntime: actors, stream: 'ITEMS' }));
    application.provide(ObjectStorage, {
      kind: 's3',
      bucket: 'demo-objects-bucket',
      region: 'us-east-1',
    });
    const items = pgTable('decoupled_items', { id: text('id').primaryKey() });
    const database = application.database.postgres('items', { schema: { items } });
    const Item = application.model(items, { name: 'DecoupledItem', database });
    Item.create.beforeCommit({ history: true }, async function beforeCommit() {});
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected processor graph.');

    const root = await mkdtemp(join(tmpdir(), 'archimancy-proc-decoupled-'));
    try {
      const [artifact] = await emitGeneratedApplicationProcessors({
        graph,
        outDir: root,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      if (!artifact) throw new Error('expected one processor artifact');
      const generated = await readFile(join(dirname(artifact.sourcePath), 'processor.generated.ts'), 'utf8');
      const startMarker = 'const relayClosed = (async () => {';
      const endMarker = "await writeFile(readyPath, 'ready\\n');";
      const startIdx = generated.indexOf(startMarker);
      const endIdx = generated.indexOf(endMarker);
      expect(startIdx).toBeGreaterThan(-1);
      expect(endIdx).toBeGreaterThan(startIdx);
      const loopSource = generated.slice(startIdx, endIdx);

      const runScenario = async (options: {
        failEventOutbox?: boolean;
        failCommandOutbox?: boolean;
        failPosition?: boolean;
        positionResult?: number | bigint;
        failArchive?: boolean;
        failConsumerLag?: boolean;
      }) => {
        const events: Record<string, unknown>[] = [];
        const errors: Record<string, unknown>[] = [];
        const called: string[] = [];
        const fakeConsole = {
          log: (line: string) => events.push(JSON.parse(line) as Record<string, unknown>),
          error: (line: string) => errors.push(JSON.parse(line) as Record<string, unknown>),
        };
        const AsyncFn = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<void>;
        const controller = new AbortController();
        const poller = {
          recordActive: () => {},
          recordIdle: () => 1,
          wait: async () => {},
        };
        // Stop the loop cleanly after exactly one full tick.
        const stopController = { value: false };
        const patchedSource = loopSource
          .replace('while (!relayStopping)', 'while (!relayStopping && !stopController.value)')
          .replaceAll('await relayPoller.wait(', 'stopController.value = true; await relayPoller.wait(');
        const exactRunner = new AsyncFn(
          'console',
          'stopController',
          'relayStopping',
          'lastCleanupAt',
          'archiveInFlight',
          'maintenanceInFlight',
          'modelChangesCompactionInFlight',
          'maxConcurrentMaintenanceLanes',
          'bookkeepingArchive',
          'bookkeepingRetention',
          'relayController',
          'relayPoller',
          'heartbeatStopped',
          'touchHeartbeat',
          'operationAuthoritySql',
          'eventLog',
          'relayPostgresEventOutbox',
          'relayPostgresCommandOutbox',
          'positionApplicationModelChanges',
          'archivePostgresCommandBookkeepingPartitions',
          'maintainPostgresCommandBookkeeping',
          'compactPostgresModelChangesToFrontier',
          'pruneRetiredPostgresSearchIndexes',
          'observePostgresOutboxLag',
          'observeCommandProcessor',
          `${patchedSource}\nawait relayClosed;\nawait Promise.all([archiveInFlight?.catch(() => undefined), maintenanceInFlight?.catch(() => undefined), modelChangesCompactionInFlight?.catch(() => undefined)]);`,
        );
        await exactRunner(
          fakeConsole,
          stopController,
          false,
          0,
          undefined,
          undefined,
          undefined,
          3,
          { sink: { putObject: async () => {} }, baseUri: 's3://demo/archive' },
          { replayWindowSeconds: 86400, auditWindowSeconds: 86400, publishedOutboxWindowSeconds: 43200, publicStreamWindowSeconds: 86400 },
          controller,
          poller,
          true,
          async () => {},
          { unsafe: async () => [] },
          {
            consumerLag: async () => {
              called.push('consumerLag');
              if (options.failConsumerLag) throw new Error('consumer-lag-boom');
              return { pending: 0 };
            },
          },
          async () => {
            called.push('relayEventOutbox');
            if (options.failEventOutbox) throw new Error('event-relay-boom');
            return { published: 0 };
          },
          async () => {
            called.push('relayCommandOutbox');
            if (options.failCommandOutbox) throw new Error('command-relay-boom');
            return { published: 0 };
          },
          async () => {
            called.push('positionChanges');
            if (options.failPosition) throw new Error('position-boom');
            return options.positionResult ?? 42;
          },
          async () => {
            called.push('archive');
            if (options.failArchive) throw new Error('s3-timeout-boom');
            return { archived: 1 };
          },
          async () => {
            called.push('cleanup');
            return { deleted: 0 };
          },
          async () => {
            called.push('compact');
            return { deleted: 0 };
          },
          async () => ({ deletedDocuments: 0, deletedAppliedChanges: 0, deletedGenerations: 0, deletedIndexRows: 0 }),
          async () => {
            called.push('databaseLag');
            return { pendingEvents: 0, refusedEvents: 0 };
          },
          async (status: string) => {
            called.push(`observe:${status}`);
          },
        );
        return { events, errors, called };
      };

      // Event outbox failure must not starve command outbox, positioning, archival, cleanup, compaction, or observation,
      // and must report degraded (never running).
      const eventFailed = await runScenario({ failEventOutbox: true });
      expect(eventFailed.errors).toContainEqual({ event: 'archimancy-event-outbox-relay-failure', error: 'event-relay-boom' });
      expect(eventFailed.called).toEqual(expect.arrayContaining([
        'relayEventOutbox',
        'relayCommandOutbox',
        'positionChanges',
        'archive',
        'cleanup',
        'compact',
        'databaseLag',
        'consumerLag',
        'observe:degraded',
      ]));
      expect(eventFailed.called).not.toContain('observe:running');
      expect(eventFailed.events).toContainEqual(expect.objectContaining({
        event: 'archimancy-command-processor-observation',
        relayFailures: { eventOutbox: 'event-relay-boom' },
      }));

      // Command outbox failure must not starve positioning or maintenance and must report degraded.
      const commandFailed = await runScenario({ failCommandOutbox: true });
      expect(commandFailed.errors).toContainEqual({ event: 'archimancy-command-outbox-relay-failure', error: 'command-relay-boom' });
      expect(commandFailed.called).toEqual(expect.arrayContaining(['positionChanges', 'archive', 'cleanup', 'compact', 'observe:degraded']));
      expect(commandFailed.called).not.toContain('observe:running');

      // Positioning failure must skip compaction cleanly without starving archival, cleanup, or observation, and report degraded.
      const positionFailed = await runScenario({ failPosition: true });
      expect(positionFailed.errors).toContainEqual({ event: 'archimancy-model-change-position-failure', error: 'position-boom' });
      expect(positionFailed.called).not.toContain('compact');
      expect(positionFailed.called).toEqual(expect.arrayContaining(['archive', 'cleanup', 'databaseLag', 'consumerLag', 'observe:degraded']));
      expect(positionFailed.called).not.toContain('observe:running');

      // Recovery on a subsequent tick clears relayFailures and returns observation to running.
      const observations: Array<{ status: string; reason?: string }> = [];
      let tick = 0;
      const recoveryRunner = new (Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<void>)(
        'console', 'relayStopping', 'lastCleanupAt', 'archiveInFlight', 'maintenanceInFlight', 'modelChangesCompactionInFlight', 'maxConcurrentMaintenanceLanes', 'bookkeepingArchive', 'bookkeepingRetention',
        'relayController', 'relayPoller', 'heartbeatStopped', 'touchHeartbeat', 'operationAuthoritySql', 'eventLog',
        'relayPostgresEventOutbox', 'relayPostgresCommandOutbox', 'positionApplicationModelChanges',
        'archivePostgresCommandBookkeepingPartitions', 'maintainPostgresCommandBookkeeping',
        'compactPostgresModelChangesToFrontier', 'pruneRetiredPostgresSearchIndexes', 'observePostgresOutboxLag',
        'observeCommandProcessor',
        `${loopSource
          .replace('while (!relayStopping)', 'while (!relayStopping && tickCount < 2)')
          .replace('const relayClosed = (async () => {', 'let tickCount = 0; const relayClosed = (async () => {')
          .replace('if (publishedAny) {', 'tickCount += 1; if (publishedAny) {')
          .replaceAll('await relayPoller.wait(', 'await maintenanceInFlight; await modelChangesCompactionInFlight; lastCleanupAt = 0; await relayPoller.wait(')}\nawait relayClosed;\nawait Promise.all([archiveInFlight?.catch(() => undefined), maintenanceInFlight?.catch(() => undefined), modelChangesCompactionInFlight?.catch(() => undefined)]);`,
      );
      await recoveryRunner(
        { log: () => {}, error: () => {} },
        false,
        0,
        undefined,
        undefined,
        undefined,
        3,
        undefined,
        { replayWindowSeconds: 86400, auditWindowSeconds: 86400, publishedOutboxWindowSeconds: 43200, publicStreamWindowSeconds: 86400 },
        new AbortController(),
        { recordActive: () => {}, recordIdle: () => 1, wait: async () => {} },
        true,
        async () => {},
        { unsafe: async () => [] },
        { consumerLag: async () => ({ pending: 0 }) },
        async () => {
          tick += 1;
          if (tick === 1) throw new Error('transient-outbox-boom');
          return { published: 0 };
        },
        async () => ({ published: 0 }),
        async () => 1,
        async () => ({ archived: 0 }),
        async () => ({ deleted: 0 }),
        async () => ({ deleted: 0 }),
        async () => ({ deletedDocuments: 0, deletedAppliedChanges: 0, deletedGenerations: 0, deletedIndexRows: 0 }),
        async () => ({ pendingEvents: 0, refusedEvents: 0 }),
        async (status: string, reason?: string) => {
          observations.push({ status, ...(reason ? { reason } : {}) });
        },
      );
      expect(observations).toEqual([
        { status: 'degraded', reason: 'outbox-relay-failure' },
        { status: 'running' },
      ]);

      // Falsy bigint frontier 0n must still trigger compaction (!== undefined check, not truthiness).
      const zeroFrontier = await runScenario({ positionResult: 0n });
      expect(zeroFrontier.errors).toEqual([]);
      expect(zeroFrontier.called).toEqual(expect.arrayContaining(['positionChanges', 'archive', 'cleanup', 'compact', 'observe:running']));

      // Archive failure and consumerLag failure must still emit observation with databaseLag and clear maintenanceInFlight.
      const archiveAndLagFailed = await runScenario({ failArchive: true, failConsumerLag: true });
      expect(archiveAndLagFailed.errors).toContainEqual({ event: 'archimancy-bookkeeping-maintenance-failure', step: 'archive', error: 's3-timeout-boom' });
      expect(archiveAndLagFailed.errors).toContainEqual({ event: 'archimancy-bookkeeping-maintenance-failure', step: 'consumerLag', error: 'consumer-lag-boom' });
      expect(archiveAndLagFailed.events).toContainEqual(expect.objectContaining({
        event: 'archimancy-command-processor-observation',
        databaseLag: { pendingEvents: 0, refusedEvents: 0 },
      }));

      // Slow/stalled S3 archival MUST NOT block maintainPostgresCommandBookkeeping or compactPostgresModelChangesToFrontier.
      let releaseArchive = () => {};
      const archiveBlocked = new Promise<void>((resolve) => { releaseArchive = resolve; });
      const decoupledCalls: string[] = [];
      const slowArchiveRunner = new (Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<void>)(
        'console', 'relayStopping', 'lastCleanupAt', 'archiveInFlight', 'maintenanceInFlight', 'modelChangesCompactionInFlight', 'maxConcurrentMaintenanceLanes', 'bookkeepingArchive', 'bookkeepingRetention',
        'relayController', 'relayPoller', 'heartbeatStopped', 'touchHeartbeat', 'operationAuthoritySql', 'eventLog',
        'relayPostgresEventOutbox', 'relayPostgresCommandOutbox', 'positionApplicationModelChanges',
        'archivePostgresCommandBookkeepingPartitions', 'maintainPostgresCommandBookkeeping',
        'compactPostgresModelChangesToFrontier', 'pruneRetiredPostgresSearchIndexes', 'observePostgresOutboxLag',
        'observeCommandProcessor',
        `${loopSource
          .replace('while (!relayStopping)', 'while (!relayStopping && tickForSlow < 1)')
          .replace('const relayClosed = (async () => {', 'let tickForSlow = 0; const relayClosed = (async () => {')
          .replace('if (publishedAny) {', 'tickForSlow += 1; if (publishedAny) {')}\nawait relayClosed;\nawait Promise.all([maintenanceInFlight?.catch(() => undefined), modelChangesCompactionInFlight?.catch(() => undefined)]);`,
      );
      let archiveStarted = () => {};
      const archiveStartedPromise = new Promise<void>((resolve) => { archiveStarted = resolve; });
      const slowRunPromise = slowArchiveRunner(
        { log: () => {}, error: () => {} },
        false,
        0,
        undefined,
        undefined,
        undefined,
        3,
        { sink: { putObject: async () => {} }, baseUri: 's3://demo/archive' },
        { replayWindowSeconds: 86400, auditWindowSeconds: 86400, publishedOutboxWindowSeconds: 43200, publicStreamWindowSeconds: 86400 },
        new AbortController(),
        { recordActive: () => {}, recordIdle: () => 1, wait: async () => {} },
        true,
        async () => {},
        { unsafe: async () => [] },
        { consumerLag: async () => ({ pending: 0 }) },
        async () => ({ published: 0 }),
        async () => ({ published: 0 }),
        async () => 42,
        async () => {
          decoupledCalls.push('archive-started');
          archiveStarted();
          await archiveBlocked;
          decoupledCalls.push('archive-finished');
          return { archived: 1 };
        },
        async () => {
          decoupledCalls.push('cleanup');
          return { deleted: 0 };
        },
        async () => {
          decoupledCalls.push('compact');
          return { deleted: 0 };
        },
        async () => ({ deletedDocuments: 0, deletedAppliedChanges: 0, deletedGenerations: 0, deletedIndexRows: 0 }),
        async () => ({ pendingEvents: 0, refusedEvents: 0 }),
        async () => {},
      );
      await archiveStartedPromise;
      await slowRunPromise;
      expect(decoupledCalls).toContain('archive-started');
      expect(decoupledCalls).toContain('cleanup');
      expect(decoupledCalls).toContain('compact');
      expect(decoupledCalls).not.toContain('archive-finished');
      releaseArchive();

      // Small PostgreSQL pools bound concurrent maintenance lanes and rotate fairly across ticks without starvation.
      const runPoolBudgetScenario = async (maxLanes: number, ticks: number) => {
        let inFlight = 0;
        let peakInFlight = 0;
        const ran: string[] = [];
        const startedPerTick: string[][] = [];
        let tickIndex = -1;
        const runner = new (Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<void>)(
          'console', 'relayStopping', 'lastCleanupAt', 'archiveInFlight', 'maintenanceInFlight', 'modelChangesCompactionInFlight', 'maxConcurrentMaintenanceLanes', 'bookkeepingArchive', 'bookkeepingRetention',
          'relayController', 'relayPoller', 'heartbeatStopped', 'touchHeartbeat', 'operationAuthoritySql', 'eventLog',
          'relayPostgresEventOutbox', 'relayPostgresCommandOutbox', 'positionApplicationModelChanges',
          'archivePostgresCommandBookkeepingPartitions', 'maintainPostgresCommandBookkeeping',
          'compactPostgresModelChangesToFrontier', 'pruneRetiredPostgresSearchIndexes', 'observePostgresOutboxLag',
          'observeCommandProcessor',
          `${loopSource
            .replace('while (!relayStopping)', `while (!relayStopping && budgetTick < ${ticks})`)
            .replace('const relayClosed = (async () => {', 'let budgetTick = 0; const relayClosed = (async () => {')
            .replace('if (publishedAny) {', 'budgetTick += 1; if (publishedAny) {')
            .replaceAll('await relayPoller.wait(', 'await Promise.all([archiveInFlight?.catch(() => undefined), maintenanceInFlight?.catch(() => undefined), modelChangesCompactionInFlight?.catch(() => undefined)]); lastCleanupAt = 0; await relayPoller.wait(')}\nawait relayClosed;`,
        );
        const track = (name: string) => async () => {
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          ran.push(name);
          startedPerTick[tickIndex]?.push(name);
          await new Promise<void>((resolve) => setImmediate(resolve));
          inFlight -= 1;
          return name === 'archive' ? { archived: 0 } : { deleted: 0 };
        };
        await runner(
          { log: () => {}, error: () => {} },
          false,
          0,
          undefined,
          undefined,
          undefined,
          maxLanes,
          { sink: { putObject: async () => {} }, baseUri: 's3://demo/archive' },
          { replayWindowSeconds: 86400, auditWindowSeconds: 86400, publishedOutboxWindowSeconds: 43200, publicStreamWindowSeconds: 86400 },
          new AbortController(),
          { recordActive: () => {}, recordIdle: () => 1, wait: async () => {} },
          true,
          async () => {},
          { unsafe: async () => [] },
          { consumerLag: async () => ({ pending: 0 }) },
          async () => {
            tickIndex += 1;
            startedPerTick.push([]);
            return { published: 0 };
          },
          async () => ({ published: 0 }),
          async () => 42,
          track('archive'),
          track('cleanup'),
          track('compact'),
          async () => ({ deletedDocuments: 0, deletedAppliedChanges: 0, deletedGenerations: 0, deletedIndexRows: 0 }),
          async () => ({ pendingEvents: 0, refusedEvents: 0 }),
          async () => {},
        );
        return { peakInFlight, ran, startedPerTick };
      };

      const tinyPool = await runPoolBudgetScenario(1, 3);
      expect(tinyPool.peakInFlight).toBe(1);
      expect(tinyPool.startedPerTick).toEqual([['cleanup'], ['compact'], ['archive']]);

      const mediumPool = await runPoolBudgetScenario(2, 2);
      expect(mediumPool.peakInFlight).toBe(2);
      expect(mediumPool.startedPerTick[0]).toEqual(['cleanup', 'compact']);
      expect(mediumPool.startedPerTick[1]).toEqual(['archive', 'cleanup']);

      const defaultPool = await runPoolBudgetScenario(3, 1);
      expect(defaultPool.peakInFlight).toBe(3);
      expect(defaultPool.startedPerTick[0]).toEqual(['cleanup', 'compact', 'archive']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
