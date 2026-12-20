import { expect, it } from 'vitest';
import { admitLocalMemberUpdate, localMemberUpdateIneligibility, type LocalDevelopmentMemberProcess,
  type LocalMemberUpdateHost } from '../src/application-process-member-update.js';

const node: LocalMemberUpdateHost = Object.freeze({ platform: 'darwin', execPath: '/neutral/bin/node', runtime: 'node' });
const bun: LocalMemberUpdateHost = Object.freeze({ ...node, runtime: 'bun' });
const worker = Object.freeze({ sourceArtifact: { path: '/neutral/worker/runtime.mjs' }, executable: '/neutral/bin/node',
  args: ['/neutral/worker/runtime.mjs'] });
const selection = (origin: LocalDevelopmentMemberProcess['origin']): LocalDevelopmentMemberProcess => Object.freeze({
  kind: 'local-development-member-process', origin,
  slotProvider: { specifier: '@archimancy/biomancy/member-slot', export: 'localMemberSlotProvider' } });

it('keeps either selection on an eligible Node worker', () => {
  for (const origin of ['default', 'profile'] as const) {
    const selected = selection(origin);
    expect(admitLocalMemberUpdate(selected, 'runtime:reactive:web', worker, false, node, () => { throw new Error('no log'); }))
      .toBe(selected);
  }
});

it('falls back to process replacement and names the reason when the default meets an ineligible worker', () => {
  const observed: string[] = [];
  const observe = (outcome: string) => { observed.push(outcome); };
  expect(admitLocalMemberUpdate(selection('default'), 'runtime:reactive:web', worker, false, bun, observe)).toBeUndefined();
  expect(admitLocalMemberUpdate(selection('default'), 'runtime:reactive:web',
    { ...worker, sourceArtifact: { path: '/neutral/worker/runtime.js' } }, false, node, observe)).toBeUndefined();
  expect(admitLocalMemberUpdate(selection('default'), 'runtime:reactive:web', worker, true, node, observe)).toBeUndefined();
  expect(observed).toEqual([
    'process replacement: the Local host runs under Bun (runtime:reactive:web)',
    'process replacement: the worker is not a Node .mjs module (runtime:reactive:web)',
    'process replacement: the worker has a qualification channel (runtime:reactive:web)',
  ]);
});

it('refuses an explicit profile choice on an ineligible worker', () => {
  expect(() => admitLocalMemberUpdate(selection('profile'), 'runtime:reactive:web', worker, false, bun, () => {}))
    .toThrow('LOCAL_DEV_MEMBER_PROCESS_SELECTION_INVALID');
  expect(() => admitLocalMemberUpdate(selection('profile'), 'runtime:reactive:web', { ...worker, args: [...worker.args, '--inspect'] },
    false, node, () => {})).toThrow('LOCAL_DEV_MEMBER_PROCESS_SELECTION_INVALID');
});

it('names each ineligibility', () => {
  expect(localMemberUpdateIneligibility(worker, false, node)).toBeUndefined();
  expect(localMemberUpdateIneligibility(worker, false, { ...node, runtime: 'other' })).toBe('the Local host is not Node');
  expect(localMemberUpdateIneligibility(worker, false, { ...node, platform: 'win32' })).toBe('Windows Local hosts have no inherited update pipe');
  expect(localMemberUpdateIneligibility({ ...worker, executable: '/other/node' }, false, node))
    .toBe('the worker does not run on the host Node executable');
  expect(localMemberUpdateIneligibility({ ...worker, args: [] }, false, node)).toBe('the worker has launch arguments besides its module');
});
