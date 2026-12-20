// typecast-file-boundary: protocol doubles construct narrowed command states to exercise client transitions.
import { ApplicationCommandClient, ApplicationCommandFailedError, type ApplicationCommandProgress, ApplicationCommandRejectedError, type ApplicationCommandTransport, applicationCommandIdentity, createApplicationClientId, createHttpApplicationCommandTransport, isApplicationCommandHandle } from '@archimancy/client';
import { describe, expect, it, vi } from 'vitest';

describe('browser-safe durable command client', () => {
  it('generates a UUID from getRandomValues when randomUUID is unavailable on local HTTP', () => {
    const id = createApplicationClientId({
      getRandomValues(value) {
        const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        bytes.forEach((_, index) => {
          bytes[index] = index;
        });
        return value;
      },
    });
    expect(id).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f');
  });

  it('keeps transport acknowledgement, durable result, model revision, workflow, and reconciliation independent', async () => {
    let observations = 0;
    const transport: ApplicationCommandTransport = {
      async submit(command, _input, options) { return { protocol: 'archimancy.command/v1alpha1', command, commandId: options.commandId, correlationId: options.commandId, transport: 'acknowledged', durableResult: 'pending', progressCursor: 'opaque', workflow: 'notStarted', reconciliation: 'notObserved' }; },
      async progress(command) {
        observations += 1;
        return observations === 1
          ? { protocol: 'archimancy.command/v1alpha1', command, commandId: 'command-1', correlationId: 'command-1', transport: 'acknowledged', durableResult: 'succeeded', output: { renamed: true }, modelRevision: 'revision-2', workflow: 'notStarted', reconciliation: 'progressing', progressCursor: 'opaque' }
          : neverProgress();
      },
    };
    const client = new ApplicationCommandClient(transport, { id: () => 'command-1', poll: { initialMs: 10, maxMs: 10 } });
    const handle = await client.submit<Record<never, never>, { renamed: boolean }>('cards.rename.v1', {});
    await handle.refresh();
    expect(handle.getSnapshot()).toMatchObject({ phase: 'succeeded', transport: 'acknowledged', durableResult: 'succeeded', output: { renamed: true }, modelRevision: 'revision-2', workflow: 'notStarted', reconciliation: 'progressing' });
    handle.dispose();
  });

  it('preserves unknown outcome after a submission transport failure for deliberate recovery', async () => {
    const client = new ApplicationCommandClient({ async submit() { throw new Error('connection closed after write'); }, async progress() { return neverProgress(); } }, { id: () => 'unknown-command' });
    const handle = await client.submit('cards.rename.v1', {});
    expect(handle.getSnapshot()).toMatchObject({ phase: 'unknown', transport: 'failed', durableResult: 'unknown', commandId: 'unknown-command' });
  });

  it('reconciles a lost submission acknowledgement by retained identity without resubmitting', async () => {
    const submissions = vi.fn(async () => {
      throw new Error('connection closed after durable commit');
    });
    const reconciliation = vi.fn(async (command: string, identity: { readonly commandId: string; readonly idempotencyKey: string }) => ({
      protocol: 'archimancy.command/v1alpha1' as const,
      command,
      commandId: identity.commandId,
      correlationId: identity.commandId,
      transport: 'acknowledged' as const,
      durableResult: 'succeeded' as const,
      output: { identity: 'entry-1' },
      workflow: 'notStarted' as const,
      reconciliation: 'ready' as const,
    }));
    const client = new ApplicationCommandClient({
      submit: submissions,
      progress: async () => neverProgress(),
      reconcile: reconciliation,
    }, { id: () => 'lost-ack-command' });

    const handle = await client.submit('GuestBookEntry.create', { message: 'hello' }, { idempotencyKey: 'create-entry-once' });
    expect(handle).toMatchObject({ commandId: 'lost-ack-command', idempotencyKey: 'create-entry-once' });
    expect(handle.getSnapshot().durableResult).toBe('unknown');

    await handle.refresh();

    expect(handle.getSnapshot()).toMatchObject({ durableResult: 'succeeded', output: { identity: 'entry-1' }, reconciliation: 'ready' });
    expect(submissions).toHaveBeenCalledTimes(1);
    expect(reconciliation).toHaveBeenCalledTimes(1);
    expect(reconciliation).toHaveBeenCalledWith('GuestBookEntry.create', {
      commandId: 'lost-ack-command',
      idempotencyKey: 'create-entry-once',
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    handle.dispose();
  });

  it('serializes and rehydrates the original tracked handle without another submission', async () => {
    let submissions = 0;
    let reconciliations = 0;
    const client = new ApplicationCommandClient({
      async submit() {
        submissions += 1;
        throw new Error('connection closed after durable commit');
      },
      async progress() { return neverProgress(); },
      async reconcile(command, identity) {
        reconciliations += 1;
        return {
          protocol: 'archimancy.command/v1alpha1', command, commandId: identity.commandId,
          correlationId: identity.commandId, transport: 'acknowledged', durableResult: 'succeeded',
          output: { identity: 'entry-2' }, workflow: 'notStarted', reconciliation: 'ready',
        };
      },
    }, { id: () => 'rehydrated-command' });

    const original = await client.submit('GuestBookEntry.create', { message: 'hello' }, { idempotencyKey: 'rehydrate-once' });
    let substitutedSnapshots = 0;
    let substitutedRefreshes = 0;
    expect(Object.isFrozen(original)).toBe(true);
    expect(() => Object.assign(original, {
      getSnapshot: () => { substitutedSnapshots += 1; return forgedSucceededState('GuestBookEntry.create', original.commandId); },
      refresh: async () => { substitutedRefreshes += 1; },
    })).toThrow(TypeError);
    const serialized = JSON.parse(JSON.stringify(applicationCommandIdentity(original)));
    const resolved = client.rehydrate<{ identity: string }>(serialized);

    expect(Object.isFrozen(applicationCommandIdentity(original))).toBe(true);
    expect(resolved).toBe(original);
    expect(() => Object.assign(resolved, {
      getSnapshot: () => { substitutedSnapshots += 1; return forgedSucceededState('GuestBookEntry.create', resolved.commandId); },
      refresh: async () => { substitutedRefreshes += 1; },
    })).toThrow(TypeError);
    expect(() => Object.defineProperties(resolved, {
      commandId: { value: 'forged-command' },
      idempotencyKey: { value: 'forged-key' },
      refresh: { value: async () => { substitutedRefreshes += 1; } },
    })).toThrow(TypeError);
    expect(() => Object.setPrototypeOf(resolved, { getSnapshot: () => forgedSucceededState('Forged.command', 'forged-command') })).toThrow(TypeError);
    await resolved.refresh();
    expect(resolved.getSnapshot()).toMatchObject({ durableResult: 'succeeded', output: { identity: 'entry-2' } });
    expect(submissions).toBe(1);
    expect(reconciliations).toBe(1);
    expect(substitutedSnapshots).toBe(0);
    expect(substitutedRefreshes).toBe(0);
    resolved.dispose();
  });

  it('fails closed when rehydration conflicts with a retained command identity', async () => {
    const client = new ApplicationCommandClient({
      async submit(command, _input, options) {
        return { protocol: 'archimancy.command/v1alpha1', command, commandId: options.commandId, correlationId: options.commandId, transport: 'acknowledged', durableResult: 'pending', progressCursor: 'pending', workflow: 'notStarted', reconciliation: 'notObserved' };
      },
      async progress() { return neverProgress(); },
    }, { id: () => 'retained-command' });
    const handle = await client.submit('GuestBookEntry.create', {}, { idempotencyKey: 'retained-key' });

    expect(() => client.rehydrate({
      apiVersion: 'archimancy.applicationCommandIdentity/v1alpha1',
      command: 'GuestBookEntry.delete',
      commandId: handle.commandId,
      idempotencyKey: handle.idempotencyKey,
    })).toThrow('already tracked with another identity');
    handle.dispose();
  });

  it('keeps stale disposal idempotent and scoped to the exact retained entry and handle', async () => {
    const client = new ApplicationCommandClient({
      async submit(command, _input, options) {
        return { protocol: 'archimancy.command/v1alpha1', command, commandId: options.commandId, correlationId: options.commandId, transport: 'acknowledged', durableResult: 'pending', progressCursor: 'pending', workflow: 'notStarted', reconciliation: 'notObserved' };
      },
      async progress() { return neverProgress(); },
    }, { id: () => 'replacement-retained-command' });
    const original = await client.submit('GuestBookEntry.create', {}, { idempotencyKey: 'replacement-retained-key' });
    const identity = applicationCommandIdentity(original);
    const copied = { ...original };
    expect(isApplicationCommandHandle(original)).toBe(true);
    expect(isApplicationCommandHandle(copied)).toBe(false);
    expect(() => applicationCommandIdentity(copied)).toThrow('client-owned handle');

    original.dispose();
    expect(isApplicationCommandHandle(original)).toBe(false);
    const replacement = client.rehydrate(identity);
    expect(replacement).not.toBe(original);
    expect(Object.isFrozen(replacement)).toBe(true);
    original.dispose();

    expect(client.rehydrate(identity)).toBe(replacement);
    expect(() => client.rehydrate({
      apiVersion: 'archimancy.applicationCommandIdentity/v1alpha1',
      command: 'GuestBookEntry.delete',
      commandId: identity.commandId,
      idempotencyKey: 'conflicting-replacement-key',
    })).toThrow('already tracked with another identity');
    replacement.dispose();
    replacement.dispose();
  });

  for (const completion of ['late-pending', 'aborted'] as const) {
    it(`does not restart polling when a disposed refresh completes as ${completion}`, async () => {
      let beginReconcile!: () => void;
      const reconcileStarted = new Promise<void>(resolve => { beginReconcile = resolve; });
      let finishReconcile!: (progress: ApplicationCommandProgress) => void;
      let rejectReconcile!: (error: unknown) => void;
      const reconcileResult = new Promise<ApplicationCommandProgress>((resolve, reject) => {
        finishReconcile = resolve;
        rejectReconcile = reject;
      });
      const progressSignals: AbortSignal[] = [];
      const identity = {
        apiVersion: 'archimancy.applicationCommandIdentity/v1alpha1' as const,
        command: 'GuestBookEntry.create',
        commandId: `disposed-${completion}`,
        idempotencyKey: `disposed-${completion}-once`,
      };
      const client = new ApplicationCommandClient({
        async submit() { throw new Error('not used'); },
        async progress(_command, _cursor, options) {
          if (options?.signal) progressSignals.push(options.signal);
          return neverProgress();
        },
        async reconcile(_command, _identity, options) {
          beginReconcile();
          if (completion === 'aborted') {
            options?.signal?.addEventListener('abort', () => {
              rejectReconcile(new DOMException('Aborted', 'AbortError'));
            }, { once: true });
          }
          return reconcileResult;
        },
      }, { poll: { initialMs: 10, maxMs: 10 } });
      const original = client.rehydrate(identity);
      const refreshing = original.refresh();
      await reconcileStarted;
      original.dispose();
      const replacement = client.rehydrate(identity);
      if (completion === 'late-pending') {
        finishReconcile({
          protocol: 'archimancy.command/v1alpha1',
          command: identity.command,
          commandId: identity.commandId,
          correlationId: identity.commandId,
          transport: 'acknowledged',
          durableResult: 'pending',
          progressCursor: 'orphan-cursor',
          workflow: 'notStarted',
          reconciliation: 'notObserved',
        });
      }
      await refreshing;
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(progressSignals).toEqual([]);
      expect(replacement.getSnapshot()).toMatchObject({
        phase: 'unknown',
        durableResult: 'unknown',
        revision: 0,
      });
      replacement.dispose();
    });
  }

  it('rehydrates after client replacement and point-reconciles without submit replay', async () => {
    const originalClient = new ApplicationCommandClient({
      async submit() { throw new Error('acknowledgement lost after durable commit'); },
      async progress() { return neverProgress(); },
    }, { id: () => 'replacement-command' });
    const original = await originalClient.submit('GuestBookEntry.create', {}, { idempotencyKey: 'replacement-key' });
    const identity = applicationCommandIdentity(original);
    original.dispose();
    let submissions = 0;
    let reconciliations = 0;
    const replacementClient = new ApplicationCommandClient({
      async submit() { submissions += 1; throw new Error('rehydration must not submit'); },
      async progress() { throw new Error('rehydrated identity has no cursor'); },
      async reconcile(command, retained) {
        reconciliations += 1;
        return {
          protocol: 'archimancy.command/v1alpha1', command, commandId: retained.commandId,
          correlationId: retained.commandId, transport: 'acknowledged', durableResult: 'succeeded',
          output: { identity: 'entry-after-reload' }, workflow: 'notStarted', reconciliation: 'ready',
        };
      },
    });

    const rehydrated = replacementClient.rehydrate<{ identity: string }>(identity);
    let substitutedRefreshes = 0;
    expect(rehydrated.getSnapshot()).toMatchObject({ phase: 'unknown', durableResult: 'unknown' });
    expect(Object.isFrozen(rehydrated)).toBe(true);
    expect(() => Object.assign(rehydrated, {
      getSnapshot: () => forgedSucceededState(identity.command, identity.commandId),
      refresh: async () => { substitutedRefreshes += 1; },
    })).toThrow(TypeError);
    expect(() => Object.assign(original, { refresh: async () => { substitutedRefreshes += 1; } })).toThrow(TypeError);
    await rehydrated.refresh();
    expect(rehydrated.getSnapshot()).toMatchObject({ durableResult: 'succeeded', output: { identity: 'entry-after-reload' } });
    expect(submissions).toBe(0);
    expect(reconciliations).toBe(1);
    expect(substitutedRefreshes).toBe(0);
    rehydrated.dispose();
  });

  it('validates the HTTP command protocol and never treats acknowledgement as success', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ protocol: 'archimancy.command/v1alpha1', command: 'cards.rename.v1', commandId: 'command-1', correlationId: 'command-1', transport: 'acknowledged', durableResult: 'pending', progressCursor: 'opaque' }), { status: 200 }));
    const transport = createHttpApplicationCommandTransport({ baseUrl: 'https://catalog.test', fetch: fetch as unknown as typeof globalThis.fetch });
    await expect(transport.submit('cards.rename.v1', {}, { commandId: 'command-1', idempotencyKey: 'retry-1' })).resolves.toMatchObject({ transport: 'acknowledged', durableResult: 'pending' });
    expect(fetch).toHaveBeenCalledWith('https://catalog.test/commands/cards.rename.v1/submit', expect.objectContaining({ method: 'POST', body: JSON.stringify({ input: {}, commandId: 'command-1', idempotencyKey: 'retry-1' }) }));
  });

  it('uses the identity-only HTTP reconciliation route after acknowledgement loss', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      protocol: 'archimancy.command/v1alpha1',
      command: 'cards.rename.v1',
      commandId: 'command-1',
      correlationId: 'command-1',
      transport: 'acknowledged',
      durableResult: 'succeeded',
      output: { renamed: true },
      reconciliation: 'ready',
    }), { status: 200 }));
    const transport = createHttpApplicationCommandTransport({ baseUrl: 'https://catalog.test', fetch: fetch as unknown as typeof globalThis.fetch });

    await expect(transport.reconcile?.('cards.rename.v1', {
      commandId: 'command-1',
      idempotencyKey: 'rename-once',
    })).resolves.toMatchObject({ durableResult: 'succeeded', commandId: 'command-1' });
    expect(fetch).toHaveBeenCalledWith('https://catalog.test/commands/cards.rename.v1/reconcile', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ commandId: 'command-1', idempotencyKey: 'rename-once' }),
    }));
  });

  it('resolves execute only after the durable result succeeds', async () => {
    const transport: ApplicationCommandTransport = {
      async submit(command, _input, options) {
        return { protocol: 'archimancy.command/v1alpha1', command, commandId: options.commandId, correlationId: options.commandId, transport: 'acknowledged', durableResult: 'pending', progressCursor: 'cursor', workflow: 'notStarted', reconciliation: 'notObserved' };
      },
      async progress(command) {
        return { protocol: 'archimancy.command/v1alpha1', command, commandId: 'execute-1', correlationId: 'execute-1', transport: 'acknowledged', durableResult: 'succeeded', output: { identity: 'entry-1' }, workflow: 'notStarted', reconciliation: 'notObserved' };
      },
    };
    const client = new ApplicationCommandClient(transport, { id: () => 'execute-1', poll: { initialMs: 10, maxMs: 10 } });
    await expect(client.execute('GuestBookEntry.create', { message: 'hello' })).resolves.toEqual({ identity: 'entry-1' });
  });

  it('rejects execute with the durable domain rejection', async () => {
    const transport: ApplicationCommandTransport = {
      async submit(command, _input, options) {
        return { protocol: 'archimancy.command/v1alpha1', command, commandId: options.commandId, correlationId: options.commandId, transport: 'acknowledged', durableResult: 'pending', progressCursor: 'rejected', workflow: 'notStarted', reconciliation: 'notObserved' };
      },
      async progress(command) {
        return { protocol: 'archimancy.command/v1alpha1', command, commandId: 'rejected-1', correlationId: 'rejected-1', transport: 'acknowledged', durableResult: 'rejected', rejection: { name: 'forbidden', payload: { reason: 'reader' } }, workflow: 'notStarted', reconciliation: 'notObserved' };
      },
    };
    const client = new ApplicationCommandClient(transport, { id: () => 'rejected-1' });
    await expect(client.execute('GuestBookEntry.create', { message: 'hello' })).rejects.toBeInstanceOf(ApplicationCommandRejectedError);
  });

  it('rejects execute with a distinct redacted terminal processing failure', async () => {
    const transport: ApplicationCommandTransport = {
      async submit(command, _input, options) {
        return { protocol: 'archimancy.command/v1alpha1', command, commandId: options.commandId, correlationId: options.commandId, transport: 'acknowledged', durableResult: 'pending', progressCursor: 'failed', workflow: 'notStarted', reconciliation: 'notObserved' };
      },
      async progress(command) {
        return { protocol: 'archimancy.command/v1alpha1', command, commandId: 'failed-1', correlationId: 'failed-1', transport: 'acknowledged', durableResult: 'failed', failure: { code: 'processing_failed', attempts: 5 }, workflow: 'notStarted', reconciliation: 'failed' };
      },
    };
    const client = new ApplicationCommandClient(transport, { id: () => 'failed-1' });
    const execution = client.execute('GuestBookEntry.create', { message: 'hello' });
    await expect(execution).rejects.toBeInstanceOf(ApplicationCommandFailedError);
    await expect(execution).rejects.toMatchObject({
      name: 'ApplicationCommandFailedError',
      code: 'ARCHIMANCY_COMMAND_FAILED',
      failure: { code: 'processing_failed', attempts: 5 },
    });
  });

  it('rejects execute with a typed database refusal that names the constraint, after one attempt', async () => {
    const refusal = { reason: 'unique_violation', sqlState: '23505', constraint: 'entries_slug_key', table: 'entries' } as const;
    const transport: ApplicationCommandTransport = {
      async submit(command, _input, options) {
        return { protocol: 'archimancy.command/v1alpha1', command, commandId: options.commandId, correlationId: options.commandId, transport: 'acknowledged', durableResult: 'pending', progressCursor: 'refused', workflow: 'notStarted', reconciliation: 'notObserved' };
      },
      async progress(command) {
        return { protocol: 'archimancy.command/v1alpha1', command, commandId: 'refused-1', correlationId: 'refused-1', transport: 'acknowledged', durableResult: 'failed', failure: { code: 'database_refused', attempts: 1, refusal }, workflow: 'notStarted', reconciliation: 'failed' };
      },
    };
    const client = new ApplicationCommandClient(transport, { id: () => 'refused-1' });
    const execution = client.execute('GuestBookEntry.create', { message: 'hello' });
    await expect(execution).rejects.toMatchObject({
      name: 'ApplicationCommandFailedError',
      code: 'ARCHIMANCY_COMMAND_FAILED',
      failure: { code: 'database_refused', attempts: 1, refusal },
      message: 'Application command GuestBookEntry.create was refused by the database: unique_violation on constraint entries_slug_key, table entries.',
    });
  });
});

function neverProgress(): ApplicationCommandProgress { return { protocol: 'archimancy.command/v1alpha1', command: 'cards.rename.v1', commandId: 'command-1', correlationId: 'command-1', transport: 'acknowledged', durableResult: 'pending', progressCursor: 'opaque' }; }

function forgedSucceededState(command: string, commandId: string) {
  return {
    protocol: 'archimancy.command/v1alpha1' as const,
    command,
    commandId,
    correlationId: commandId,
    phase: 'succeeded' as const,
    transport: 'acknowledged' as const,
    durableResult: 'succeeded' as const,
    workflow: 'notStarted' as const,
    reconciliation: 'ready' as const,
    revision: 999,
  };
}
