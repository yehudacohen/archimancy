// typecast-file-boundary: Minimal graph fixtures isolate publisher authority selection.
import { describe, expect, it } from 'vitest';
import { type ApplicationGraphNode, applicationCommandEventLogProvider } from '../src/index.js';

const provider = (id: string): ApplicationGraphNode => ({
  id, kind: 'provider', name: id, stability: 'stable', interface: 'EventLog', implementation: 'nats-jetstream',
});
const processor = (id: string, eventLog: string): ApplicationGraphNode => ({
  id, kind: 'processor', name: id, stability: 'stable', runtime: 'node', inference: 'generated', lifecycle: 'longLived',
  deployment: { replicas: 1, concurrency: 1, maxAckPending: 16, resources: { requests: { cpu: '100m', memory: '128Mi' }, limits: { cpu: '500m', memory: '512Mi' } }, disruption: { maxUnavailable: 1 } },
  handlers: [{ nodeId: 'handler.write' }], eventLog: { nodeId: eventLog, interface: 'EventLog' },
});

describe('generated command publisher authority', () => {
  it('selects the owning processor authority even with unrelated event logs', () => {
    const nodes = [provider('events.unrelated'), provider('events.owned'), processor('processor.write', 'events.owned')];
    for (const ordered of [nodes, [...nodes].reverse()]) {
      expect(applicationCommandEventLogProvider(ordered, new Set(['handler.write']), 'gateway.write').id).toBe('events.owned');
    }
  });

  it('supports a unique application authority for an actor-query caller without command handlers', () => {
    expect(applicationCommandEventLogProvider([provider('events')], new Set(), 'gateway.actor').id).toBe('events');
  });

  it('rejects ambiguous ambient authority', () => {
    expect(() => applicationCommandEventLogProvider([provider('a'), provider('b')], new Set(), 'gateway.actor')).toThrow('exactly one EventLog');
  });

  it('rejects conflicting processor authorities', () => {
    expect(() => applicationCommandEventLogProvider([
      provider('a'), provider('b'), processor('first', 'a'), processor('second', 'b'),
    ], new Set(['handler.write']), 'gateway.write')).toThrow('exactly one EventLog');
  });

  it('does not replace a missing selected provider with an unrelated one', () => {
    expect(() => applicationCommandEventLogProvider([
      provider('unrelated'), processor('processor.write', 'missing'),
    ], new Set(['handler.write']), 'gateway.write')).toThrow('exactly one EventLog');
  });
});
