import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { app, applicationGraphFor, EventLog } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';

describe('generated command processor liveness heartbeat', () => {
  it('decouples heartbeat refreshes from blocking relay work and configures a 5s exec probe timeout', async () => {
    const application = app('neutral-heartbeat', { namespace: 'tests' });
    application.provide(EventLog, EventLog.jetStream());
    const items = pgTable('neutral_heartbeat_items', { id: text('id').primaryKey() });
    const database = application.database.postgres('items', { schema: { items } });
    const Item = application.model(items, { name: 'NeutralHeartbeatItem', database });
    Item.create.beforeCommit({ history: true }, async function beforeCommit() {});
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected neutral processor graph.');

    const root = await mkdtemp(join(tmpdir(), 'archimancy-neutral-heartbeat-'));
    try {
      const artifacts = await emitGeneratedApplicationProcessors({
        graph,
        outDir: root,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      const artifact = artifacts[0];
      if (!artifact) throw new Error('Expected emitted command processor artifact.');

      // Verify Kubernetes manifest probe timeouts and thresholds (5s timeout, failureThreshold 6 for readiness & liveness).
      const deployment = artifact.resources.find(resource => resource.kind === 'Deployment');
      const template = deployment?.spec?.template;
      const podSpec = template && typeof template === 'object' ? Reflect.get(template, 'spec') : undefined;
      const containers = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'containers') : undefined;
      const container = Array.isArray(containers) ? containers[0] : undefined;
      expect(container).toMatchObject({
        readinessProbe: { periodSeconds: 5, timeoutSeconds: 5, failureThreshold: 6 },
        livenessProbe: { periodSeconds: 20, timeoutSeconds: 5, failureThreshold: 6 },
        startupProbe: { timeoutSeconds: 5 },
      });

      // Execute the actual emitted heartbeat block in isolation to verify
      // independent timer refreshes, non-overlapping writes, and race-free stop.
      const source = await readFile(join(dirname(artifact.sourcePath), 'processor.generated.ts'), 'utf8');
      const start = source.indexOf('let heartbeatStopped = false;');
      const end = source.indexOf('async function retryStartup(', start);
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      expect(source).toContain("if (typeof stopHeartbeat === 'function') await stopHeartbeat();");
      expect(source).toContain('signal: relayController.signal, onProgress: recordRelayProgress');
      expect(source).toContain('await yieldRelayLoop();');

      let scheduledCallback: (() => void) | undefined;
      let scheduledDelayMs: number | undefined;
      let unrefCalled = false;
      let clearedHandle: unknown;
      const timerHandle = {
        unref() {
          unrefCalled = true;
        },
      };
      const writes: Array<{ path: string; resolve: () => void }> = [];

      const runtime: unknown = runInNewContext(
        `${source.slice(start, end)}; ({ touchHeartbeat, stopHeartbeat })`,
        {
          heartbeatPath: '/tmp/neutral/heartbeat',
          Date,
          Promise,
          writeFile: (path: string) =>
            new Promise<void>(resolve => {
              writes.push({ path, resolve });
            }),
          setInterval: (callback: () => void, ms: number) => {
            scheduledCallback = callback;
            scheduledDelayMs = ms;
            return timerHandle;
          },
          clearInterval: (handle: unknown) => {
            clearedHandle = handle;
          },
        },
      );
      const touchHeartbeat = typeof runtime === 'object' && runtime !== null ? Reflect.get(runtime, 'touchHeartbeat') : undefined;
      const stopHeartbeat = typeof runtime === 'object' && runtime !== null ? Reflect.get(runtime, 'stopHeartbeat') : undefined;
      if (typeof touchHeartbeat !== 'function' || typeof stopHeartbeat !== 'function') {
        throw new Error('Expected emitted heartbeat lifecycle helpers.');
      }

      expect(scheduledDelayMs).toBe(10_000);
      expect(unrefCalled).toBe(true);
      expect(scheduledCallback).toBeTypeOf('function');

      // Simulate periodic timer firing while an outer relay iteration is blocked.
      scheduledCallback?.();
      expect(writes).toHaveLength(1);
      expect(writes[0]?.path).toBe('/tmp/neutral/heartbeat');

      // Overlapping ticks while a write is still in flight must not pile up writes.
      scheduledCallback?.();
      expect(writes).toHaveLength(1);

      // Once the first write settles, the next tick refreshes heartbeat again.
      writes[0]?.resolve();
      await vi.waitFor(() => {
        scheduledCallback?.();
        expect(writes).toHaveLength(2);
      });

      // stopHeartbeat clears the interval and waits for the in-flight write before returning.
      let stopped = false;
      const stopPromise = Promise.resolve(stopHeartbeat()).then(() => {
        stopped = true;
      });
      await Promise.resolve();
      expect(clearedHandle).toBe(timerHandle);
      expect(stopped).toBe(false);

      writes[1]?.resolve();
      await stopPromise;
      expect(stopped).toBe(true);

      // Late callbacks after stopHeartbeat must not recreate the heartbeat file.
      scheduledCallback?.();
      await touchHeartbeat();
      expect(writes).toHaveLength(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
