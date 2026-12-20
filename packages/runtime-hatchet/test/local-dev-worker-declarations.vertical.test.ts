// typecast-file-boundary: A prototype-only SDK client and malformed declaration options exercise pure SDK declaration constructors; no client initialization, transport or worker lifecycle.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import { expect, it } from 'vitest';
import { inspectLocalDevHatchetCallbackDeclarations, prepareLocalDevHatchetCallbackDeclarations } from '../src/local-dev-worker-declarations.js';

const client = () => Object.assign(Object.create(HatchetClient.prototype), { _config: {} }) as HatchetClient;
const prepare = () => prepareLocalDevHatchetCallbackDeclarations(client(), { ordinary: ['Effect', 'Saga'], durable: ['Signal', 'Orchestration'] });
it('prepares every hosted ordinary/durable callback with real SDK declarations and preserves originals', async () => {
  const f = prepare(), callback = async () => ({}), options = { name: 'Effect', retries: 2, fn: callback };
  const effect = f.task(options); f.task({ name: 'Saga', fn: callback });
  f.durableTask({ name: 'Signal', fn: callback }); f.durableTask({ name: 'Orchestration', fn: callback });
  const candidate = f.complete(); expect(f.complete()).toBe(candidate);
  expect(inspectLocalDevHatchetCallbackDeclarations(candidate)).toBe(candidate.declarations);
  expect(candidate.callbackCount).toBe(4); expect(options.fn).toBe(callback);
  expect(effect.definition._tasks[0]?.fn).not.toBe(callback);
  expect(effect.definition._tasks[0]?.retries).toBe(2);
  for (const declaration of candidate.declarations) {
    const task = [...declaration.definition._tasks, ...declaration.definition._durableTasks][0];
    if (!task?.fn) throw new Error('NEUTRAL_CALLBACK_MISSING');
    await task.fn({}, undefined as never);
  }
  expect(await candidate.join()).toMatchObject({ parents: { started: 4, active: 0, settled: 4, unobserved: 0 } });
  expect(candidate).not.toHaveProperty('idle'); expect(candidate).not.toHaveProperty('authority');
  expect(() => inspectLocalDevHatchetCallbackDeclarations({ ...candidate })).toThrow('check=candidate');
});
it('refuses incomplete, duplicate, wrong registration and unknown lifecycle callbacks', () => {
  const incomplete = prepare(); incomplete.task({ name: 'Effect', fn: async () => ({}) });
  expect(() => incomplete.complete()).toThrow('check=incomplete');
  expect(() => incomplete.task({ name: 'Saga', fn: async () => ({}) })).toThrow('check=state');
  const duplicate = prepare(); duplicate.task({ name: 'Effect', fn: async () => ({}) });
  expect(() => duplicate.task({ name: 'Effect', fn: async () => ({}) })).toThrow('CALLBACK_DECLARATION_INVALID');
  expect(() => prepare().task({ name: 'Signal', fn: async () => ({}) })).toThrow('CALLBACK_DECLARATION_INVALID');
  expect(() => prepare().task({ name: 'Effect', fn: async () => ({}), onSuccess: async () => ({}) })).toThrow('CALLBACK_DECLARATION_INVALID');
});
it('snapshots roster, refuses case-fold collisions and never invokes option/roster accessors', () => {
  const ordinary = ['Effect'], f = prepareLocalDevHatchetCallbackDeclarations(client(), { ordinary, durable: [] });
  ordinary[0] = 'Other'; f.task({ name: 'Effect', fn: async () => ({}) }); expect(f.complete().callbackCount).toBe(1);
  expect(() => prepareLocalDevHatchetCallbackDeclarations(client(), { ordinary: ['Effect'], durable: ['effect'] })).toThrow('check=membership');
  let reads = 0;
  expect(() => prepare().task({ name: 'Effect', get fn() { reads++; return async () => ({}); } })).toThrow('CALLBACK_DECLARATION_INVALID');
  expect(() => prepareLocalDevHatchetCallbackDeclarations(client(), { get ordinary() { reads++; return []; }, durable: [] })).toThrow('check=accessor');
  expect(reads).toBe(0);
});
it.each(['callback', 'membership', 'hook', 'client'])('refuses changed prepared declarations (%s)', change => {
  const f = prepareLocalDevHatchetCallbackDeclarations(client(), { ordinary: ['Effect'], durable: [] });
  const declaration = f.task({ name: 'Effect', fn: async () => ({}) }), candidate = f.complete();
  const task = declaration.definition._tasks[0]; if (!task) throw new Error('NEUTRAL_TASK');
  if (change === 'callback') task.fn = async () => ({});
  if (change === 'membership') declaration.definition._tasks.push({ name: 'extra', fn: async () => ({}) });
  if (change === 'hook') declaration.definition.onSuccess = async () => ({});
  if (change === 'client') declaration.client = undefined;
  expect(() => inspectLocalDevHatchetCallbackDeclarations(candidate)).toThrow('check=changed');
});
it('refuses client method overrides without calling them', () => {
  const selected = client(); let calls = 0;
  Object.defineProperty(selected, 'task', { value: () => { calls++; throw new Error('private'); } });
  expect(() => prepareLocalDevHatchetCallbackDeclarations(selected, { ordinary: ['Effect'], durable: [] })).toThrow('check=client');
  expect(calls).toBe(0);
});

it('preserves the SDK callback receiver and returns only closed errors for hostile proxy traps', async () => {
  const f = prepareLocalDevHatchetCallbackDeclarations(client(), { ordinary: ['Effect'], durable: [] });
  const declaration = f.task({ name: 'Effect', fn: function(this: { name: string }) { return Promise.resolve({ name: this.name }); } });
  const candidate = f.complete(), task = declaration.definition._tasks[0]; if (!task?.fn) throw new Error('NEUTRAL_TASK');
  expect(await task.fn({}, undefined as never)).toEqual({ name: 'Effect' }); await candidate.join();
  const hostile = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('must never escape private content'); } });
  expect(() => prepare().task(hostile)).toThrow('check=options');
  expect(() => prepareLocalDevHatchetCallbackDeclarations(client(), hostile as never)).toThrow('check=membership');
});
it('makes a late factory call fail closed for an already completed candidate', () => {
  const f = prepareLocalDevHatchetCallbackDeclarations(client(), { ordinary: ['Effect'], durable: [] });
  f.task({ name: 'Effect', fn: async () => ({}) }); const candidate = f.complete();
  expect(() => f.task({ name: 'Effect', fn: async () => ({}) })).toThrow('check=state');
  expect(() => inspectLocalDevHatchetCallbackDeclarations(candidate)).toThrow('check=state');
});


it('refuses SDK middleware before construction and if it appears after preparation', () => {
  const selected = client(); Object.defineProperty(selected, '_config', { value: { middleware: { after: async () => ({}) } } });
  expect(() => prepareLocalDevHatchetCallbackDeclarations(selected, { ordinary: ['Effect'], durable: [] })).toThrow('check=client');
  const changed = client(), builder = prepareLocalDevHatchetCallbackDeclarations(changed, { ordinary: ['Effect'], durable: [] });
  builder.task({ name: 'Effect', fn: async () => ({}) }); const candidate = builder.complete();
  Object.defineProperty(changed, '_config', { value: { middleware: {} } });
  expect(() => inspectLocalDevHatchetCallbackDeclarations(candidate)).toThrow('check=client');
});


it.each(['ordinary', 'durable'])('joins detached children accepted through the actual prepared %s callback', async registration => {
  const builder = prepareLocalDevHatchetCallbackDeclarations(client(), { ordinary: registration === 'ordinary' ? ['Effect'] : [], durable: registration === 'durable' ? ['Effect'] : [] });
  let resolveParent!: () => void, resolveChild!: () => void;
  const parent = new Promise<void>(yes => { resolveParent = yes; }), child = new Promise<void>(yes => { resolveChild = yes; });
  let candidate: ReturnType<typeof builder.complete>;
  const options = { name: 'Effect', fn: (_input: unknown, context: unknown) => {
    expect(candidate.childDispatch(context, () => child)).toBe(child); return parent;
  } };
  const declaration = registration === 'ordinary' ? builder.task(options) : builder.durableTask(options);
  candidate = builder.complete(); const context = {};
  const task = [...declaration.definition._tasks, ...declaration.definition._durableTasks][0]; if (!task?.fn) throw new Error('NEUTRAL_TASK');
  const returned = task.fn({}, context as never);
  let joined = false; const joining = candidate.join().then(value => { joined = true; return value; });
  try {
    resolveParent(); await returned; await Promise.resolve(); expect(joined).toBe(false);
    expect(candidate.observation()).toMatchObject({ active: 0 });
    expect(candidate.continuationObservation()).toMatchObject({ children: { active: 1 }, unobservedContexts: 0 });
    expect(() => candidate.childDispatch(context, async () => {})).toThrow('CHILD_CONTEXT_UNCONFIRMED');
  } finally { resolveParent(); resolveChild(); await returned; await joining; }
  expect(await joining).toMatchObject({ parents: { settled: 1 }, children: { active: 0, settled: 1 } });
  expect(inspectLocalDevHatchetCallbackDeclarations(candidate)).toBe(candidate.declarations);
});
