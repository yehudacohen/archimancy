// typecast-file-boundary: neutral Docker/provider mocks execute no daemon effects.
import { Docker } from 'alchemy/Docker/Docker';
import type { Volume } from 'alchemy/Docker/Volume';
import { Providers } from 'alchemy/Docker/Providers';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { ExitCode } from 'effect/unstable/process/ChildProcessSpawner';
import { expect, it } from 'vitest';
import { applicationLocalPostgresFencedProvidersFromDocker, fencedApplicationLocalPostgresDockerService } from '../src/local-postgres-fenced-docker.js';

const token = 'a'.repeat(64);
function fixture() {
  const calls: string[] = [];
  let label = token;
  const docker = { volume: {
    inspect: (name: string, context?: string) => Effect.sync(() => {
      calls.push(`inspect:${context}:${name}`);
      return { Name: name, Labels: { 'alchemy::archimancy-volume-claim': label },
        CreatedAt: '2026-01-01T00:00:00Z', Driver: 'local', Scope: 'local', Mountpoint: '/inert/data', Options: {} };
    }),
    remove: (name: string, context?: string) => Effect.sync(() => {
      calls.push(`remove:${context}:${name}`);
      return { stdout: name, stderr: '', exitCode: ExitCode(0) };
    }),
  } } as unknown as Docker['Service'];
  return { calls, docker, foreign() { label = 'b'.repeat(64); } };
}

it('honors exact explicit delete intent through the actual Alchemy Volume provider without daemon effects', async () => {
  const f = fixture();
  const layer = applicationLocalPostgresFencedProvidersFromDocker(async () => {}, Layer.succeed(Docker, f.docker),
    [{ name: 'disposable-data', context: 'selected-daemon', token, deletion: 'delete' }]);
  await Effect.runPromise(Effect.gen(function* () {
    const providers = yield* Providers;
    const provider = providers.get<Volume>('Docker.Volume');
    if (!provider) throw new Error('Missing real Volume provider');
    yield* provider.delete({ id: 'disposable', fqn: 'disposable', instanceId: 'instance',
      olds: { name: 'disposable-data', context: 'selected-daemon' },
      output: { id: 'disposable-data', name: 'disposable-data', driver: 'local', driverOpts: {}, labels: {}, createdAt: 0 },
      session: {} as Parameters<typeof provider.delete>[0]['session'], bindings: [] });
  }).pipe(Effect.provide(layer), Effect.provideService(Stack, {} as Stack['Service']), Effect.provideService(Stage, 'resources')));
  expect(f.calls).toEqual(['inspect:selected-daemon:disposable-data', 'remove:selected-daemon:disposable-data']);
});

it('retains every unmarked sibling and refuses foreign name/context or token before removal', async () => {
  const f = fixture();
  const guarded = fencedApplicationLocalPostgresDockerService(f.docker, async () => {}, [
    { name: 'disposable-data', context: 'selected-daemon', token, deletion: 'delete' },
    ...['retained-one', 'retained-two', 'retained-three'].map(name => ({ name, context: 'selected-daemon', token })),
  ]);
  for (const name of ['retained-one', 'retained-two', 'retained-three', 'foreign']) {
    await expect(Effect.runPromise(guarded.volume.remove(name, 'selected-daemon'))).rejects.toThrow('RETAINED_VOLUME_REMOVAL_FORBIDDEN');
  }
  await expect(Effect.runPromise(guarded.volume.remove('disposable-data', 'foreign-daemon'))).rejects.toThrow('RETAINED_VOLUME_REMOVAL_FORBIDDEN');
  expect(f.calls).toEqual([]);
  f.foreign();
  await expect(Effect.runPromise(guarded.volume.remove('disposable-data', 'selected-daemon'))).rejects.toThrow('FOREIGN_VOLUME_CLAIM');
  expect(f.calls).toEqual(['inspect:selected-daemon:disposable-data']);
});

it('checks current ownership before read, between read and removal, and after the effect', async () => {
  for (const stage of ['before', 'after-read', 'after-remove']) {
    const f = fixture();
    const guarded = fencedApplicationLocalPostgresDockerService(f.docker, async () => {
      if (stage === 'before' || (stage === 'after-read' && f.calls.some(call => call.startsWith('inspect:')))
        || (stage === 'after-remove' && f.calls.some(call => call.startsWith('remove:')))) throw new Error(`lost-${stage}`);
    }, [{ name: 'disposable-data', context: 'selected-daemon', token, deletion: 'delete' }]);
    await expect(Effect.runPromise(guarded.volume.remove('disposable-data', 'selected-daemon'))).rejects.toThrow(`lost-${stage}`);
    expect(f.calls.filter(call => call.startsWith('remove:'))).toHaveLength(stage === 'after-remove' ? 1 : 0);
    expect(f.calls.filter(call => call.startsWith('inspect:'))).toHaveLength(stage === 'before' ? 0 : 1);
  }
});

it('snapshots removal intent and never authorizes a context wildcard', async () => {
  const f = fixture();
  const claim = { name: 'retained-data', context: 'selected-daemon', token, deletion: 'retain' as 'retain' | 'delete' };
  const guarded = fencedApplicationLocalPostgresDockerService(f.docker, async () => {}, [claim]);
  claim.deletion = 'delete';
  await expect(Effect.runPromise(guarded.volume.remove('retained-data', 'selected-daemon'))).rejects.toThrow('RETAINED_VOLUME_REMOVAL_FORBIDDEN');
  expect(f.calls).toEqual([]);
  expect(() => fencedApplicationLocalPostgresDockerService(f.docker, async () => {}, { name: 'data', token, deletion: 'delete' }))
    .toThrow('VOLUME_CLAIM_INVALID');
});
