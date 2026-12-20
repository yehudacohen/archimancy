import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { instrumentApplicationCallbackRegistrations } from '../src/pipeline/entrypoint-discovery.js';

describe('cross-file Actor.on.<member> callback instrumentation (#42)', () => {
  it('instruments named, aliased, default, namespace, and object-container imported actor registrars', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-cross-file-actor-'));
    try {
      await writeFile(
        join(directory, 'actors.ts'),
        `
export const Coordinator = application.actor('coordinator', {
  key: {},
  state: {},
  protocol: {},
});
export const actors = { coordinator: Coordinator };
export default Coordinator;
`,
      );
      await writeFile(
        join(directory, 'reexport.ts'),
        `export { Coordinator as ReexportedCoordinator } from './actors.js';\n`,
      );
      const handlersFile = join(directory, 'handlers.ts');
      const handlersSource = `
import DefaultCoordinator, { Coordinator, actors } from './actors.js';
import * as actorNamespace from './actors.js';
import { ReexportedCoordinator } from './reexport.js';

const WorkflowA = application.workflow('workflow-a', {}, async (input) => input);
const helperTag = 'revisit';

Coordinator.on.revisitDue(async (state, context) => {
  await WorkflowA.start({ tag: helperTag, state, id: context.key });
});

DefaultCoordinator.on.heartbeat(async (state) => {
  return { tag: helperTag, state };
});

ReexportedCoordinator.on.wake(async (state) => {
  return { tag: helperTag, state };
});

actorNamespace.Coordinator.on.drain(async (state) => {
  return { tag: helperTag, state };
});

actors.coordinator.on.compact(async (state) => {
  return { tag: helperTag, state };
});
`;
      await writeFile(handlersFile, handlersSource);
      const instrumented = instrumentApplicationCallbackRegistrations(handlersSource, handlersFile);
      expect(instrumented).toContain('registrar: "Actor.on"');
      expect(instrumented).toContain('property: "revisitDue"');
      expect(instrumented).toContain('property: "heartbeat"');
      expect(instrumented).toContain('property: "wake"');
      expect(instrumented).toContain('property: "drain"');
      expect(instrumented).toContain('property: "compact"');
      // WorkflowA dependency must be captured in the instrumented handler metadata.
      expect(instrumented).toContain('WorkflowA');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('ignores non-actor model lifecycle registrations and non-actor event emitters', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-non-actor-on-'));
    try {
      await writeFile(
        join(directory, 'emitter.ts'),
        `export const customEmitter = { on: { tick(_fn: () => void) {} } };\n`,
      );
      const file = join(directory, 'main.ts');
      const source = `
import { customEmitter } from './emitter.js';
const Order = application.model(ordersTable, { name: 'Order', database });
Order.on.create(async (event) => { return event; });
Order.on.update(async (event) => { return event; });
Order.on.delete(async (event) => { return event; });
customEmitter.on.tick(() => {});
`;
      await writeFile(file, source);
      const instrumented = instrumentApplicationCallbackRegistrations(source, file);
      expect(instrumented).not.toContain('registrar: "Actor.on"');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('fails loudly with ACTOR_HANDLER_REGISTRAR_UNRESOLVABLE on dynamic non-resolvable .on.<member>(handler) receivers', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-dynamic-actor-on-'));
    try {
      const file = join(directory, 'dynamic.ts');
      const source = `
function resolveActor() {
  return application.actor('dynamic', { key: {}, state: {}, protocol: {} });
}
resolveActor().on.revisitDue(async (state) => state);
`;
      await writeFile(file, source);
      let caught = '';
      try {
        instrumentApplicationCallbackRegistrations(source, file);
      } catch (error) {
        caught = error instanceof Error ? error.message : String(error);
      }
      expect(caught).toMatch(/ACTOR_HANDLER_REGISTRAR_UNRESOLVABLE.*resolveActor\(\)\.on\.revisitDue/u);
      expect(caught).toContain(`at: ${file}:5:1`);
      expect(caught).toContain('why:');
      expect(caught).toContain('expression: `resolveActor().on`');
      expect(caught).toContain('fix:');
      expect(caught).toContain('example:');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
