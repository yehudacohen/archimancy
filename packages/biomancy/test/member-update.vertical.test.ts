import { inMemoryState } from 'alchemy/State';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';
import type { ApplicationLocalMemberUpdate, ApplicationLocalMemberUpdateHandle } from '@archimancy/runtime/member-slot';
import type { ApplicationLocalMemberUpdateResourceProvider } from '../../deployment-alchemy/src/local-member-update.js';
import { withConfiguredApplicationAlchemyStack } from '../../deployment-alchemy/src/application-stack-runtime.js';
import { localMemberUpdate } from '../src/member-update.js';

// The Local profile's `memberUpdate` export must satisfy the stack-side seam.
export const selected: ApplicationLocalMemberUpdateResourceProvider = localMemberUpdate;

const update: ApplicationLocalMemberUpdate = Object.freeze({ workerId: 'worker-1', memberId: 'query',
  expected: { artifactId: null, generation: 1 },
  artifact: { artifactId: 'sha256:' + 'b'.repeat(64), compatibilityId: 'sha256:' + 'c'.repeat(64), reference: 'one-use' } });

async function applyInLocalStack(handle: ApplicationLocalMemberUpdateHandle | undefined) {
  const handles = { get: (workerId: string) => (handle?.workerId === workerId ? handle : undefined) };
  let output: unknown;
  await withConfiguredApplicationAlchemyStack({
    name: 'biomancy-member-update-fixture', stage: 'local', providers: localMemberUpdate.provider(handles),
    runtime: { state: inMemoryState(), configuration: ConfigProvider.fromUnknown({}), dev: true }, assertCurrent: async () => {},
  }, async stack => {
    output = await stack.apply(Effect.gen(function* () {
      const scope = yield* Effect.scope;
      return yield* localMemberUpdate.declare('neutral.member-update', update, { scope });
    }));
  });
  return output;
}

it('records an installed generation from the Local handle in the owning stack', async () => {
  const delivered: ApplicationLocalMemberUpdate[] = [];
  const output = await applyInLocalStack({ workerId: 'worker-1', async deliver(value) {
    delivered.push(value);
    return { kind: 'replaced', current: { artifactId: value.artifact.artifactId, generation: 2 } };
  } });
  expect(output).toEqual({ kind: 'replaced', current: { artifactId: update.artifact.artifactId, generation: 2 } });
  expect(delivered).toEqual([update]);
});

it('returns a declined or missing worker as restart-required output instead of failing the apply', async () => {
  expect(await applyInLocalStack({ workerId: 'worker-1', async deliver() {
    return { kind: 'restart-required', reason: 'process', detail: 'missing binding helper' };
  } })).toEqual({ kind: 'restart-required', reason: 'process', detail: 'missing binding helper' });
  expect(await applyInLocalStack(undefined)).toEqual({ kind: 'restart-required', reason: 'process',
    detail: 'no live update handle for this worker' });
});
