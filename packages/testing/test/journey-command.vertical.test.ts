// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import {
  ApplicationCommandClient,
  type ApplicationCommandProgress,
  type ApplicationCommandTransport,
  ApplicationQueryClient,
  type ApplicationQuerySnapshot,
  type ApplicationQueryTransport,
  isApplicationCommandClient,
  isApplicationQueryClient,
  queryInputKey,
} from '@archimancy/client';
import { describe, expect, it } from 'vitest';
import {
  applicationClientJourneyAdapter,
  defineJourneyAdapter,
  type JourneyExecutionAdapter,
  type JourneyRunOptions,
  journey,
  runJourney,
} from '../src/journey.js';

const digest = `sha256:${'c'.repeat(64)}`;

function options(runId: string): JourneyRunOptions {
  return {
    application: 'journey-command-test',
    mode: 'local',
    runId,
    fixtureSeed: `fixture-${runId}`,
    sourceRevision: 'test-revision',
    sourceDigest: digest,
  };
}

function environment(runId: string) {
  return {
    isolation: {
      id: `lease-${runId}`,
      scope: `journey-command/${runId}`,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      orphanPolicy: 'retain-with-remediation' as const,
    },
    providerReceipts: [],
    physicalResourceReceipts: [],
    evidence: [],
  };
}

interface CommandRecord {
  readonly command: string;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly input: unknown;
  readonly result: 'succeeded' | 'rejected' | 'failed';
  readonly output?: unknown;
}

function generatedApplicationAdapter(store: Map<string, CommandRecord>, state: { value: unknown; unavailable?: boolean; loseAcknowledgement?: boolean; submissions?: Array<Record<string, unknown>> }): JourneyExecutionAdapter {
  const commandTransport: ApplicationCommandTransport = {
    async submit(command, input, request) {
      state.submissions?.push({ ...request });
      if (state.unavailable) throw new Error('generated command transport unavailable');
      const existing = [...store.values()].find(record => record.idempotencyKey === request.idempotencyKey);
      const sameInput = existing && JSON.stringify(existing.input) === JSON.stringify(input);
      const record = existing ?? {
        command,
        commandId: request.commandId,
        idempotencyKey: request.idempotencyKey,
        input,
        result: command === 'Account.reject.v1' ? 'rejected' : command === 'Account.fail.v1' ? 'failed' : 'succeeded',
        ...(command === 'Account.update.v1' ? { output: { revision: 2 } } : {}),
      };
      if (!existing) store.set(request.idempotencyKey, record);
      const effective = existing && !sameInput
        ? { ...record, result: 'rejected' as const, output: undefined }
        : record;
      if (existing && !sameInput) store.set(request.idempotencyKey, effective);
      if (!existing && effective.result === 'succeeded') state.value = effective.output;
      if (state.loseAcknowledgement && !existing) throw new Error('acknowledgement lost after durable commit');
      return {
        protocol: 'archimancy.command/v1alpha1', command, commandId: request.commandId,
        correlationId: request.commandId, transport: 'acknowledged', durableResult: 'pending',
        progressCursor: request.idempotencyKey,
      };
    },
    async progress(command, cursor) {
      const record = store.get(cursor);
      if (!record) throw new Error('command progress was not retained');
      return progressFor(record, command);
    },
    async reconcile(command, identity) {
      const record = store.get(identity.idempotencyKey);
      if (!record) throw new Error('command identity is not known');
      return progressFor(record, command);
    },
  };
  const commandClient = new ApplicationCommandClient(commandTransport, { id: () => 'generated-command-1', poll: { initialMs: 10, maxMs: 10, factor: 1 } });
  const queryTransport: ApplicationQueryTransport = {
    async snapshot<TInput, TValue>(query: string, input: TInput): Promise<ApplicationQuerySnapshot<TValue>> {
      return {
        kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query,
        inputKey: queryInputKey(input), value: state.value as TValue, cursor: 'state-1', capability: 'resetOnly', generatedAt: new Date().toISOString(),
      };
    },
    subscribe: () => undefined,
  };
  const queryClient = new ApplicationQueryClient(queryTransport);
  const baseAdapter = defineJourneyAdapter({
    mode: 'local',
    boundary: 'public-admission',
    supports: requirement => requirement === 'application-commands',
    begin: async (_definition, runOptions) => environment(runOptions.runId),
    runAs: async (_identity, closure) => closure(),
    describeOwnedResource: () => ({ id: 'none', kind: 'none', scope: 'journey-command/unused', summary: 'none' }),
    verifyCleanupAuthority: async () => true,
  });
  return applicationClientJourneyAdapter(baseAdapter, { commandClient, queryClient });
}

function progressFor(record: CommandRecord, command: string): ApplicationCommandProgress {
  return {
    protocol: 'archimancy.command/v1alpha1', command, commandId: record.commandId,
    correlationId: record.commandId, transport: 'acknowledged', durableResult: record.result,
    ...(record.output === undefined ? {} : { output: record.output }),
    ...(record.result === 'rejected' ? { rejection: { name: 'idempotency_conflict', payload: { field: 'input' } } } : {}),
    ...(record.result === 'failed' ? { failure: { code: 'processing_failed' as const, attempts: 2 } } : {}),
    reconciliation: record.result === 'succeeded' ? 'ready' : 'failed',
  };
}

describe('generated command seam in source-owned journeys', () => {
  it('runs a public query-only journey without a command client and blocks a command journey before setup', async () => {
    let begins = 0;
    const queryClient = new ApplicationQueryClient({
      async snapshot<TInput, TValue>(query: string, input: TInput): Promise<ApplicationQuerySnapshot<TValue>> {
        return {
          kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query,
          inputKey: queryInputKey(input), value: { revision: 'retained-1' } as TValue,
          cursor: 'retained-1', capability: 'resetOnly', generatedAt: new Date().toISOString(),
        };
      },
      subscribe: () => undefined,
    });
    const base = defineJourneyAdapter({
      mode: 'local', boundary: 'public-admission',
      supports: requirement => requirement === 'application-queries' || requirement === 'application-commands',
      begin: async (_definition, runOptions) => { begins += 1; return environment(runOptions.runId); },
      runAs: async (_identity, closure) => closure(),
      describeOwnedResource: () => ({ id: 'none', kind: 'none', scope: 'journey-query/unused', summary: 'none' }),
      verifyCleanupAuthority: async () => true,
    });
    const adapter = applicationClientJourneyAdapter(base, { queryClient });
    expect(adapter.submitCommand).toBeUndefined();
    const query = await runJourney(journey('query.only.v1', async context => {
      await context.expect(context.readApplicationState('Record.byId.v1', { id: 'record-1' }))
        .toEqual({ revision: 'retained-1' });
    }, { requirements: ['application-queries'] }), adapter, options('query-only'));
    expect(query.status).toBe('passed');
    expect(begins).toBe(1);

    const command = await runJourney(journey('query.cannot-command.v1', async () => {
      throw new Error('command journey entered without a command client');
    }, { requirements: ['application-commands'] }), adapter, options('query-command'));
    expect(command.status).toBe('blocked');
    expect(command.diagnostics.map(item => item.code)).toContain('JOURNEY_PROVIDER_INCOMPATIBLE');
    expect(begins).toBe(1);

    const missingRead = await runJourney(journey('query.missing-read.v1', async () => {
      throw new Error('query journey entered without a read method');
    }, { requirements: ['application-queries'] }), base, options('query-missing-read'));
    expect(missingRead.status).toBe('blocked');
    expect(begins).toBe(1);
    expect(() => applicationClientJourneyAdapter(base, { queryClient: { query() {} } as never }))
      .toThrow(/ApplicationQueryClient/);
  });

  it('omits absent optional command options while preserving present options', async () => {
    const absentState = { value: null as unknown, submissions: [] as Array<Record<string, unknown>> };
    const absent = await runJourney(journey('command.options-absent.v1', async context => {
      await context.submitCommand({ command: 'Account.update.v1', input: {} });
    }, { requirements: ['application-commands'] }), generatedApplicationAdapter(new Map(), absentState), options('options-absent'));
    expect(absent.status).toBe('passed');
    expect(absentState.submissions[0]).not.toHaveProperty('expectedRevision');

    const presentState = { value: null as unknown, submissions: [] as Array<Record<string, unknown>> };
    const present = await runJourney(journey('command.options-present.v1', async context => {
      await context.submitCommand({ command: 'Account.update.v1', input: {}, commandId: 'options-command', idempotencyKey: 'options-key', expectedRevision: 'revision-1' });
    }, { requirements: ['application-commands'] }), generatedApplicationAdapter(new Map(), presentState), options('options-present'));
    expect(present.status).toBe('passed');
    expect(presentState.submissions[0]).toMatchObject({ commandId: 'options-command', idempotencyKey: 'options-key', expectedRevision: 'revision-1' });
  });

  it('admits branded clients from another installation and rejects structural fakes', () => {
    const commandClient = new ApplicationCommandClient({
      async submit() { throw new Error('unused'); },
      async progress() { throw new Error('unused'); },
    });
    const queryClient = new ApplicationQueryClient({
      async snapshot() { throw new Error('unused'); },
      subscribe: () => undefined,
    });
    expect(isApplicationCommandClient(commandClient)).toBe(true);
    expect(isApplicationQueryClient(queryClient)).toBe(true);
    expect(isApplicationCommandClient({ submit() {}, rehydrate() {}, transport: { submit() {}, progress() {} } })).toBe(false);
    expect(isApplicationQueryClient({ query() {}, transport: { snapshot() {}, subscribe() {} } })).toBe(false);
  });

  it('submits, observes durable result, reads authoritative state, and records identity', async () => {
    const store = new Map<string, CommandRecord>();
    const state = { value: { revision: 1 } as unknown };
    const definition = journey('account.update.v1', async context => {
      const handle = await context.submitCommand<{ accountId: string }, { revision: number }>({
        command: 'Account.update.v1', input: { accountId: 'account-1' }, idempotencyKey: 'journey-update-1',
      });
      const result = await context.reconcileCommand(handle);
      await context.expect(result.output).toEqual({ revision: 2 });
      await context.expect(context.readApplicationState('Account.byId.v1', { accountId: 'account-1' })).toEqual({ revision: 2 });
    }, { modes: ['local'], requirements: ['application-commands'] });
    const result = await runJourney(definition, generatedApplicationAdapter(store, state), options('first-submit'));
    expect(result.status).toBe('passed');
    expect(result.actions).toEqual([expect.objectContaining({ command: 'Account.update.v1', idempotencyKey: 'journey-update-1', durableResult: 'succeeded', reconciliation: 'ready' })]);
  });

  it('distinguishes same-operation replay from changed-payload conflict across client restarts', async () => {
    const store = new Map<string, CommandRecord>();
    const state = { value: { revision: 1 } as unknown };
    const run = async (input: string, runId: string) => runJourney(journey('replay.v1', async context => {
      const handle = await context.submitCommand({ command: 'Account.update.v1', input: { accountId: input }, commandId: 'operation-1', idempotencyKey: 'operation-1' });
      const result = await context.reconcileCommand(handle);
      if (result.durableResult !== 'succeeded') throw new Error(`command did not succeed: ${result.durableResult}`);
    }, { requirements: ['application-commands'] }), generatedApplicationAdapter(store, state), options(runId));
    const initial = await run('account-1', 'replay-first');
    const replay = await run('account-1', 'replay-same');
    const conflict = await run('account-2', 'replay-conflict');
    expect(initial.status).toBe('passed');
    expect(replay.status).toBe('passed');
    expect(conflict.status).toBe('failed');
    expect(conflict.diagnostics.some(diagnostic => diagnostic.message.includes('rejected'))).toBe(true);
  });

  it('keeps rejection, processing failure, unavailable transport, and lost acknowledgement truthful', async () => {
    const cases = [
      ['Account.reject.v1', 'failed'],
      ['Account.fail.v1', 'failed'],
    ] as const;
    for (const [command, expected] of cases) {
      const state = { value: null as unknown };
      const result = await runJourney(journey(command === 'Account.reject.v1' ? 'command.reject.v1' : 'command.fail.v1', async context => {
        const handle = await context.submitCommand({ command, input: {} });
        const result = await context.reconcileCommand(handle);
        if (result.durableResult === 'rejected' || result.durableResult === 'failed') throw new Error(`command terminal result: ${result.durableResult}`);
      }, { requirements: ['application-commands'] }), generatedApplicationAdapter(new Map(), state), options(command));
      expect(result.status).toBe(expected);
      expect(result.actions).toEqual([expect.objectContaining({ durableResult: command.endsWith('reject.v1') ? 'rejected' : 'failed' })]);
    }

    const unavailableState = { value: null as unknown, unavailable: true };
    const unavailable = await runJourney(journey('command.unavailable.v1', async context => {
      const handle = await context.submitCommand({ command: 'Account.update.v1', input: {} });
      const result = await context.reconcileCommand(handle);
      if (result.durableResult !== 'succeeded') throw new Error(`command transport was not available: ${result.durableResult}`);
    }, { requirements: ['application-commands'] }), generatedApplicationAdapter(new Map(), unavailableState), options('unavailable'));
    expect(unavailable.status).toBe('failed');
    expect(unavailable.actions).toEqual([expect.objectContaining({ durableResult: 'unknown', reconciliation: 'notObserved' })]);

    const lostAckState = { value: { revision: 2 } as unknown, loseAcknowledgement: true };
    const lostAckStore = new Map<string, CommandRecord>();
    const lostAckAdapter = generatedApplicationAdapter(lostAckStore, lostAckState);
    const lostAck = await runJourney(journey('command.lost-ack.v1', async context => {
      const handle = await context.submitCommand({ command: 'Account.update.v1', input: {}, idempotencyKey: 'lost-ack' });
      await context.reconcileCommand(handle);
    }, { requirements: ['application-commands'] }), lostAckAdapter, options('lost-ack'));
    expect(lostAck.status).toBe('passed');
    expect(lostAck.actions[0]?.durableResult).toBe('succeeded');
  });

  it('blocks a journey before the handler when the selected adapter cannot cross the command boundary', async () => {
    let entered = false;
    const result = await runJourney(journey('command.unsupported.v1', async () => { entered = true; }, { requirements: ['application-commands'] }), defineJourneyAdapter({
      mode: 'deployed', boundary: 'public-admission', supports: () => false,
      begin: async (_definition, runOptions) => environment(runOptions.runId),
      runAs: async (_identity, closure) => closure(),
      describeOwnedResource: () => ({ id: 'none', kind: 'none', scope: 'journey-command/unused', summary: 'none' }),
      verifyCleanupAuthority: async () => true,
    }), { ...options('unsupported'), mode: 'deployed' });
    expect(result.status).toBe('blocked');
    expect(entered).toBe(false);
    expect(result.diagnostics[0]?.code).toBe('JOURNEY_PROVIDER_INCOMPATIBLE');
  });
});
