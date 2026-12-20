import { describe, expect, test } from 'vitest';
import {
  createRivetHostRegistry,
  defaultRivetMaxIncomingMessageSizeBytes,
  maxRivetMaxIncomingMessageSizeBytes,
  minRivetMaxIncomingMessageSizeBytes,
  resolveRivetMaxIncomingMessageSize,
} from '../src/host.js';

const noopCallbacks = {
  dispatch: async () => undefined,
  workflowCallbacks: {
    execute: async () => ({}),
    startChild: async () => ({ runId: 'r', admittedAt: '2026-12-04T00:00:00.000Z', alreadyExisted: false }),
    observeChild: async () => undefined,
    cancelChild: async () => undefined,
  },
  scheduleFire: async () => undefined,
};

describe('Rivet host maxIncomingMessageSize configuration', () => {
  test('passes 4 MiB default maxIncomingMessageSize and maxOutgoingMessageSize into RivetKit setup()', () => {
    const registry = createRivetHostRegistry(
      { endpoint: 'http://127.0.0.1:6420', pool: 'workflows' },
      'default',
      'workflows',
      noopCallbacks.dispatch,
      noopCallbacks.workflowCallbacks,
      noopCallbacks.scheduleFire,
      {},
      {},
    );
    expect(registry.config.maxIncomingMessageSize).toBe(defaultRivetMaxIncomingMessageSizeBytes);
    expect(registry.config.maxIncomingMessageSize).toBe(4 * 1024 * 1024);
    expect(registry.config.maxOutgoingMessageSize).toBe(4 * 1024 * 1024);
  });

  test('supports explicit options.maxIncomingMessageSize and ARCHIMANCY_RIVET_MAX_INCOMING_MESSAGE_SIZE env override', () => {
    const fromEnv = createRivetHostRegistry(
      { endpoint: 'http://127.0.0.1:6420', pool: 'actors' },
      'default',
      'actors',
      noopCallbacks.dispatch,
      noopCallbacks.workflowCallbacks,
      noopCallbacks.scheduleFire,
      {},
      { ARCHIMANCY_RIVET_MAX_INCOMING_MESSAGE_SIZE: '8388608' },
    );
    expect(fromEnv.config.maxIncomingMessageSize).toBe(8 * 1024 * 1024);
    expect(fromEnv.config.maxOutgoingMessageSize).toBe(8 * 1024 * 1024);

    const fromOption = createRivetHostRegistry(
      { endpoint: 'http://127.0.0.1:6420', pool: 'events' },
      'default',
      'events',
      noopCallbacks.dispatch,
      noopCallbacks.workflowCallbacks,
      noopCallbacks.scheduleFire,
      { maxIncomingMessageSize: 2 * 1024 * 1024 },
      { ARCHIMANCY_RIVET_MAX_INCOMING_MESSAGE_SIZE: '8388608' },
    );
    expect(fromOption.config.maxIncomingMessageSize).toBe(2 * 1024 * 1024);
    expect(fromOption.config.maxOutgoingMessageSize).toBe(4 * 1024 * 1024);
  });

  test('rejects out-of-bounds or non-integer maxIncomingMessageSize values', () => {
    expect(() => resolveRivetMaxIncomingMessageSize(minRivetMaxIncomingMessageSizeBytes - 1, {})).toThrow(
      /RIVET_MAX_INCOMING_MESSAGE_SIZE_INVALID/u,
    );
    expect(() => resolveRivetMaxIncomingMessageSize(maxRivetMaxIncomingMessageSizeBytes + 1, {})).toThrow(
      /RIVET_MAX_INCOMING_MESSAGE_SIZE_INVALID/u,
    );
    expect(() => resolveRivetMaxIncomingMessageSize(undefined, { ARCHIMANCY_RIVET_MAX_INCOMING_MESSAGE_SIZE: '4mb' })).toThrow(
      /RIVET_MAX_INCOMING_MESSAGE_SIZE_INVALID/u,
    );
  });
});
