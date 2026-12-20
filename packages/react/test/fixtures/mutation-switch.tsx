import { ApplicationCommandClient, createApplicationMutationOperation, createApplicationRuntimeOperation, type ApplicationMutationState } from '@archimancy/client';
import { ArchimancyProvider, ApplicationCommandClientProvider } from '@archimancy/react';
import { createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';

type Input = { id: string };
type Output = { id: string; scope: string };
// typecast: fixed fixture operation metadata supplies protocol literal discriminators.
const base = { apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', model: 'fixture', name: 'write', operation: 'custom' } as const;
const runtime = createApplicationRuntimeOperation<Input, Output>({ ...base, id: 'fixture.runtime', transport: 'runtime' });
const command = createApplicationMutationOperation<Input, Output>({ ...base, id: 'fixture.command', transport: 'command' });
let mutation: ApplicationMutationState<Input, Output>;
const seen: string[] = [];
const deferred = new Map<string, () => void>();
Reflect.set(globalThis, 'fetch', async (url: URL | RequestInfo, options?: RequestInit) => {
  const input = JSON.parse(String(options?.body)).input;
  const scope = String(url).includes('/scope-b/') ? 'b' : 'a';
  seen.push(`runtime:${scope}:${input.id}`);
  if (input.id.startsWith('late')) await new Promise<void>(resolve => { deferred.set(input.id, resolve); });
  if (new Headers(options?.headers).get('idempotency-key') !== input.id) throw new Error('Runtime identity changed');
  return Response.json({ protocol: 'archimancy.runtime/v1alpha1', operation: 'fixture.runtime', result: { id: input.id, scope } });
});
const commandOutputs = new Map<string, Output>();
const commandClient = new ApplicationCommandClient({
  async submit(name, input, options) {
    if (!input || typeof input !== 'object') throw new Error('Expected fixture input');
    const id = Reflect.get(input, 'id');
    if (typeof id !== 'string' || options.idempotencyKey !== id) throw new Error('Command identity changed');
    seen.push(`command:${id}`);
    if (id.startsWith('late')) await new Promise<void>(resolve => { deferred.set(id, resolve); });
    commandOutputs.set(options.commandId, { id, scope: 'command' });
    return { protocol: 'archimancy.command/v1alpha1', command: name, commandId: options.commandId, correlationId: options.commandId,
      progressCursor: options.commandId, transport: 'acknowledged', durableResult: 'pending', workflow: 'notStarted', reconciliation: 'notObserved' };
  },
  async progress(name, cursor) {
    const output = commandOutputs.get(cursor);
    if (output?.id.startsWith('progress-')) {
      seen.push(`progress:${output.id}`);
      await new Promise<void>(resolve => { deferred.set(`progress:${output.id}`, resolve); });
    }
    return { protocol: 'archimancy.command/v1alpha1', command: name, commandId: cursor, correlationId: cursor, transport: 'acknowledged', durableResult: 'succeeded', output: commandOutputs.get(cursor), workflow: 'notStarted', reconciliation: 'notObserved' };
  },
}, { poll: { initialMs: 10, maxMs: 10 } });
function Form({ mode }: { mode: 'runtime' | 'command' }) {
  const operation = mode === 'runtime' ? runtime : command;
  mutation = operation.useMutation({ idempotencyKey: input => input.id });
  return createElement('pre', { id: 'state' }, JSON.stringify({ data: mutation.data, pending: mutation.pending, transport: mutation.transport, durableResult: mutation.durableResult }));
}
const host = document.createElement('div'); document.body.append(host);
const root = createRoot(host);
const fixture = {
  seen,
  render(mode: 'runtime' | 'command', scope: 'a' | 'b' = 'a', commandOnly = false) {
    const child = createElement(Form, { mode });
    flushSync(() => root.render(createElement(StrictMode, undefined, commandOnly
      ? createElement(ApplicationCommandClientProvider, { client: commandClient }, child)
      : createElement(ArchimancyProvider, { baseUrl: `https://fixture.invalid/scope-${scope}`, commandClient }, child))));
  },
  async invoke(id: string) { const result = await mutation({ id }); await new Promise(resolve => setTimeout(resolve, 0)); return result; },
  reset() { flushSync(() => mutation.reset()); },
  release(id: string) { const finish = deferred.get(id); if (!finish) throw new Error('No pending response'); finish(); },
  unmount() { flushSync(() => root.unmount()); },
};
Object.assign(globalThis, { mutationFixture: fixture });
