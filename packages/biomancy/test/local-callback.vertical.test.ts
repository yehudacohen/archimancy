// typecast-file-boundary: the local provider always implements receiveLocalCallback, which the shared slot type marks optional.
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import type { ApplicationMemberSlot } from '@archimancy/runtime/member-slot';
import { localMemberSlotProvider } from '../src/member-slot.js';

type Handler = (input: string) => string;
const compatibilityId = 'sha256:' + 'c'.repeat(64);
const initial = Object.freeze({ artifactId: 'sha256:' + 'a'.repeat(64), generation: 1, handler: (input: string) => `old:${input}` });
const callback = (module: string) => ({ module, digest: 'sha256:' + createHash('sha256').update(module).digest('hex') });
const slot = (): ApplicationMemberSlot<Handler, object> => localMemberSlotProvider.create<Handler>({ compatibilityId, initial });
const receive = (target: ApplicationMemberSlot<Handler, object>, module: string, bindings: readonly unknown[]) =>
  localMemberSlotProvider.receiveLocalCallback!({ slot: target, expected: initial, compatibilityId, artifact: callback(module),
    bindings, isCurrent: () => true });

it('calls the named-binding factory with the resolved bindings in parameter order', async () => {
  const target = slot();
  const database = { prefix: 'db' }, helper = (db: { prefix: string }, value: string) => `${db.prefix}:${value}`;
  const result = await receive(target, 'export default (database, helper) => (value => helper(database, value));\n', [database, helper]);
  expect(result).toMatchObject({ kind: 'replaced', current: { generation: 2 } });
  expect(target.snapshot().handler('x')).toBe('db:x');
});

it('declines an unusable callback with a short reason and keeps serving the current handler', async () => {
  const target = slot();
  const declined = (detail: string) => ({ kind: 'restart-required', reason: 'process', detail });
  expect(await receive(target, 'export default 1;\n', [])).toEqual(declined('callback factory is not a function'));
  expect(await receive(target, 'export default (database, helper) => value => value;\n', [{}]))
    .toEqual(declined('callback expects 2 bindings, worker supplied 1'));
  expect(await receive(target, 'export default () => 1;\n', [])).toEqual(declined('callback factory did not return a function'));
  expect(await receive(target, 'throw new TypeError("broken");\n', [])).toEqual(declined('load failed: TypeError'));
  expect(target.snapshot().handler('x')).toBe('old:x');
});

it('refuses another compiler envelope before loading anything', async () => {
  const target = slot();
  const result = await localMemberSlotProvider.receiveLocalCallback!({ slot: target, expected: initial,
    compatibilityId: 'sha256:' + 'd'.repeat(64), artifact: callback('throw new Error("must not load");\n'), bindings: [], isCurrent: () => true });
  expect(result).toEqual({ kind: 'restart-required', reason: 'compatibility', detail: 'compatibility changed' });
});
