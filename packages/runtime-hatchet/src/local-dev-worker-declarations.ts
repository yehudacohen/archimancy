import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import { TaskWorkflowDeclaration } from '@hatchet-dev/typescript-sdk/v1/declaration.js';
import { createLocalDevHatchetParentChildWitness } from './local-dev-worker-children.js';

const recognizedErrors = new WeakSet<Error>();
type Check = 'accessor' | 'record' | 'client' | 'membership' | 'state' | 'options' | 'duplicate' | 'registration' | 'incomplete' | 'changed' | 'candidate';
const invalid = (check: Check) => {
  const cause = new Error(`LOCAL_DEV_WORKFLOW_CALLBACK_DECLARATION_INVALID check=${check}`); recognizedErrors.add(cause); return cause;
};
const taskFactory = HatchetClient.prototype.task, durableFactory = HatchetClient.prototype.durableTask;
type Registration = 'ordinary' | 'durable';
interface Membership { readonly ordinary: readonly string[]; readonly durable: readonly string[]; }
const own = (value: unknown, key: string): unknown => {
  if (!value || typeof value !== 'object') return undefined;
  const field = Object.getOwnPropertyDescriptor(value, key);
  if (field && !('value' in field)) throw invalid('accessor');
  return field?.value;
};
const data = (value: unknown): Readonly<Record<string, unknown>> => {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw invalid('record');
  const fields = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(fields);
  if (keys.length > 32 || keys.some(key => typeof key !== 'string')) throw invalid('record');
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(fields)) {
    const field = fields[key];
    if (!field || !('value' in field) || !field.enumerable) throw invalid('accessor');
    result[key] = field.value;
  }
  return Object.freeze(result);
};
const names = (value: unknown): readonly string[] => {
  const count = own(value, 'length');
  if (!Array.isArray(value) || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > 128) throw invalid('membership');
  const result: string[] = [];
  for (let index = 0; index < count; index++) {
    const name = own(value, String(index));
    if (typeof name !== 'string' || name.length === 0 || name.length > 512 || /[\r\n\0]/u.test(name)) throw invalid('membership');
    result.push(name);
  }
  return Object.freeze(result);
};
interface Bound {
  readonly declaration: TaskWorkflowDeclaration;
  readonly definition: object; readonly task: object; readonly callback: unknown;
  readonly fields: Readonly<Record<string, unknown>>; readonly registration: Registration;
}
export interface LocalDevHatchetCallbackDeclarations {
  readonly kind: 'callback-declarations-candidate';
  readonly declarations: readonly TaskWorkflowDeclaration[];
  readonly callbackCount: number;
  readonly observation: ReturnType<typeof createLocalDevHatchetParentChildWitness>['parentObservation'];
  readonly childDispatch: ReturnType<typeof createLocalDevHatchetParentChildWitness>['child'];
  readonly continuationObservation: ReturnType<typeof createLocalDevHatchetParentChildWitness>['observation'];
  readonly join: ReturnType<typeof createLocalDevHatchetParentChildWitness>['join'];
}
const preparations = new WeakMap<LocalDevHatchetCallbackDeclarations, () => void>();

/** @internal Private qualification factory facade only. The generated declaration
 * fragment uses these two factories BEFORE worker registration. The selected
 * SDK methods still construct the exact TaskWorkflowDeclaration objects; only
 * their original callback option is wrapped. No SDK method/map is patched.
 * Roster correspondence is not genuine client/worker/currentness authority.
 * Normal generation/admission/DEV does not select this component. */
function prepareDeclarations(client: HatchetClient, membership: Membership) {
  let state: 'preparing' | 'complete' | 'refused' = 'preparing';
  const fail = (check: 'client' | 'membership' | 'state' | 'options' | 'duplicate' | 'registration' | 'incomplete' | 'changed'): never => {
    state = 'refused'; throw invalid(check);
  };
  const checkClient = () => {
    const config = own(client, '_config');
    if (!config || typeof config !== 'object' || Object.getPrototypeOf(config) !== Object.prototype
      || Object.hasOwn(Object.prototype, 'middleware') || own(config, 'middleware') !== undefined) fail('client');
    if (Object.getPrototypeOf(client) !== HatchetClient.prototype || Object.hasOwn(client, 'task') || Object.hasOwn(client, 'durableTask')
      || HatchetClient.prototype.task !== taskFactory || HatchetClient.prototype.durableTask !== durableFactory) fail('client');
  };
  checkClient();
  const ordinary = names(own(membership, 'ordinary')), durable = names(own(membership, 'durable'));
  const expected = new Map([...ordinary.map(name => [name, 'ordinary'] as const), ...durable.map(name => [name, 'durable'] as const)]);
  if (!expected.size || expected.size > 128 || expected.size !== ordinary.length + durable.length
    || new Set([...expected.keys()].map(name => name.toLowerCase())).size !== expected.size) fail('membership');
  const witness = createLocalDevHatchetParentChildWitness(), bound: Bound[] = [], seen = new Set<string>();
  let completed: LocalDevHatchetCallbackDeclarations | undefined;
  const create = (registration: Registration, options: unknown) => {
    if (state !== 'preparing') fail('state'); checkClient();
    try {
      const fields = data(options), name = fields.name, callback = fields.fn;
      // All maintained standalone task/workflow/saga callbacks use these fixed
      // option fields. A new SDK lifecycle hook must gain explicit coverage.
      if (Object.keys(fields).some(key => !['name', 'fn', 'retries', 'backoff', 'executionTimeout', 'scheduleTimeout'].includes(key))
        || typeof name !== 'string' || typeof callback !== 'function') return fail('options');
      if (seen.has(name)) fail('duplicate');
      if (expected.get(name) !== registration) fail('registration');
      const wrapped = witness.wrap(function(this: unknown, input: unknown, context: unknown) { return Reflect.apply(callback, this, [input, context]); });
      // Reflect.apply invokes the fixed actual SDK factory, not a caller-supplied
      // facade method. This constructs declarations, never registers or starts.
      const declaration: TaskWorkflowDeclaration = Reflect.apply(registration === 'ordinary' ? taskFactory : durableFactory,
        client, [{ ...fields, fn: wrapped }]);
      if (Object.getPrototypeOf(declaration) !== TaskWorkflowDeclaration.prototype || own(declaration, 'client') !== client) fail('changed');
      const definition = own(declaration, 'definition'), ordinaryTasks = own(definition, '_tasks'), durableTasks = own(definition, '_durableTasks');
      if (!Array.isArray(ordinaryTasks) || !Array.isArray(durableTasks) || ordinaryTasks.length !== (registration === 'ordinary' ? 1 : 0)
        || durableTasks.length !== (registration === 'durable' ? 1 : 0)) fail('changed');
      const task = own(registration === 'ordinary' ? ordinaryTasks : durableTasks, '0');
      if (!task || typeof task !== 'object' || !definition || typeof definition !== 'object'
        || own(task, 'fn') !== wrapped || own(definition, 'fn') !== wrapped) return fail('changed');
      bound.push({ declaration, definition, task, callback: wrapped, fields: data(task), registration }); seen.add(name);
      return declaration;
    } catch (cause) {
      state = 'refused'; if (cause instanceof Error && recognizedErrors.has(cause)) throw cause; return fail('options');
    }
  };
  const checkPrepared = () => {
    if (state !== 'complete' || bound.length !== expected.size) fail('state'); checkClient();
    for (const entry of bound) {
      if (own(entry.declaration, 'client') !== client || own(entry.declaration, 'definition') !== entry.definition
        || own(entry.definition, 'name') !== own(entry.task, 'name') || own(entry.definition, 'fn') !== entry.callback
        || own(entry.definition, 'onFailure') !== undefined || own(entry.definition, 'onSuccess') !== undefined) fail('changed');
      const ordinaryTasks = own(entry.definition, '_tasks'), durableTasks = own(entry.definition, '_durableTasks');
      if (!Array.isArray(ordinaryTasks) || !Array.isArray(durableTasks) || ordinaryTasks.length !== (entry.registration === 'ordinary' ? 1 : 0)
        || durableTasks.length !== (entry.registration === 'durable' ? 1 : 0)
        || own(entry.registration === 'ordinary' ? ordinaryTasks : durableTasks, '0') !== entry.task) fail('changed');
      const fields = data(entry.task);
      if (Object.keys(fields).length !== Object.keys(entry.fields).length
        || Object.keys(fields).some(key => fields[key] !== entry.fields[key])) fail('changed');
    }
  };
  const reprove = () => {
    try { checkPrepared(); } catch (cause) {
      state = 'refused'; if (cause instanceof Error && recognizedErrors.has(cause)) throw cause; fail('changed');
    }
  };
  return Object.freeze({
    task: (options: unknown) => create('ordinary', options),
    durableTask: (options: unknown) => create('durable', options),
    complete(): LocalDevHatchetCallbackDeclarations {
      if (state === 'complete' && completed) { reprove(); return completed; }
      if (state !== 'preparing') fail('state');
      if (seen.size !== expected.size) fail('incomplete');
      state = 'complete';
      completed = Object.freeze({ kind: 'callback-declarations-candidate', declarations: Object.freeze(bound.map(entry => entry.declaration)),
        callbackCount: bound.length, observation: witness.parentObservation,
        childDispatch: witness.child, continuationObservation: witness.observation, join: witness.join });
      preparations.set(completed, reprove); reprove(); return completed;
    },
  });
}

/** @internal A copied/changed candidate cannot stand in for the prepared
 * callback set. This remains no engine-idle, pause or replacement permission. */
export function inspectLocalDevHatchetCallbackDeclarations(candidate: LocalDevHatchetCallbackDeclarations) {
  const reprove = preparations.get(candidate);
  if (!reprove) throw invalid('candidate');
  reprove(); return candidate.declarations;
}

/** @internal Normalize unsupported object/proxy traps to a value-free refusal. */
export function prepareLocalDevHatchetCallbackDeclarations(client: HatchetClient, membership: Membership) {
  try { return prepareDeclarations(client, membership); } catch (cause) {
    if (cause instanceof Error && recognizedErrors.has(cause)) throw cause; throw invalid('membership');
  }
}
