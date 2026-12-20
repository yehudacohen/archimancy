// app.runtimeSecret(...): app-owned secrets acquired while the application runs.
//
// Workflows store, rotate and revoke a runtime secret. Only the private
// provider runtimes named as its readers can open it, and only inside `use`,
// which holds the plaintext in memory for that call. Provider code must not
// log, return or retain the value; the framework cannot enforce that inside
// the callback.
import type { SchemaInput } from '@archimancy/sdk';
import type { ApplicationDatabaseBinding } from './application-builder.js';
import { addApplicationGraphNode, type ApplicationGraphState } from './application-graph-state.js';
import { applicationProviderGraphNodeId } from './application-identifiers.js';
import { applicationProviderPrivateRuntimeFor } from './application-providers.js';
import { type ApplicationRuntimeSecretWriter, currentApplicationRuntimeSecretWriter } from './application-runtime-secret-writer.js';
import { declaredSchema, validateMessage } from './application-schema-runtime.js';

export interface ApplicationRuntimeSecretOptions<TValue extends object> {
  /** Schema of the value, checked on store and on use. */
  readonly value: SchemaInput<TValue>;
  /** Private provider runtimes (from defineApplicationProviderRuntime) that may open the value. */
  readonly readers: readonly object[];
  /** The reader whose workload holds the private keys. Defaults to the only reader; required when there are several. */
  readonly custodian?: object;
  /** Generations kept after a store, including the new one. Default 2 (current plus previous, for rotation overlap). */
  readonly retainGenerations?: number;
  /** The application database for the sealed generations. Defaults to the application's only database. */
  readonly database?: ApplicationDatabaseBinding;
}

export interface ApplicationRuntimeSecretGenerationInfo {
  readonly secret: string;
  readonly generation: number;
  readonly storedAt: string;
}

export interface ApplicationRuntimeSecretRevocation {
  readonly secret: string;
  readonly generations: readonly number[];
  readonly keyDestroyed: boolean;
  readonly revokedAt: string;
}

/** The handle workflows use. It never returns the value. */
export interface ApplicationRuntimeSecretBinding<TValue extends object> {
  readonly kind: 'applicationRuntimeSecret';
  readonly name: string;
  /** Stores the first generation, or a new one. Workflow steps only. */
  store(value: TValue): Promise<ApplicationRuntimeSecretGenerationInfo>;
  /** Stores a new generation; refuses when nothing is stored yet. Workflow steps only. */
  rotate(value: TValue): Promise<ApplicationRuntimeSecretGenerationInfo>;
  /** Deletes every generation and destroys the secret's keys. Workflow steps only. */
  revoke(): Promise<ApplicationRuntimeSecretRevocation>;
}

export { type ApplicationRuntimeSecretWriter, installApplicationRuntimeSecretWriterResolver } from './application-runtime-secret-writer.js';

function currentWriter(name: string): ApplicationRuntimeSecretWriter {
  const writer = currentApplicationRuntimeSecretWriter();
  if (!writer) {
    throw new Error(`APPLICATION_RUNTIME_SECRET_WRITER_UNAVAILABLE: runtime secret ${name} can be stored, rotated or revoked only inside a workflow step. Start a workflow from the route or handler that acquired the value.`);
  }
  return writer;
}

const runtimeSecretSchemas = new WeakMap<object, unknown>();

/** @internal The reader host validates opened values against the declared schema. */
export function applicationRuntimeSecretSchema(binding: object): unknown {
  return runtimeSecretSchemas.get(binding);
}

export function emitApplicationRuntimeSecret<TValue extends object>(
  state: ApplicationGraphState & { readonly databases: ReadonlyMap<string, ApplicationDatabaseBinding> },
  name: string,
  options: ApplicationRuntimeSecretOptions<TValue>,
): ApplicationRuntimeSecretBinding<TValue> {
  if (!/^[a-z][a-z0-9-]{0,62}$/u.test(name)) {
    throw new Error(`Runtime secret ${JSON.stringify(name)} must be a lowercase DNS label of at most 63 characters.`);
  }
  if (state.graphNodes.some((node) => node.kind === 'runtimeSecret' && node.name === name)) {
    throw new Error(`Runtime secret ${name} is already declared.`);
  }
  const runtimes = options.readers.map((reader) => {
    const runtime = applicationProviderPrivateRuntimeFor(reader);
    if (!runtime) {
      throw new Error(`Runtime secret ${name} readers must be private provider runtimes from defineApplicationProviderRuntime(...).`);
    }
    return runtime;
  });
  const readers = runtimes.map((runtime) => runtime.contract.implementation);
  if (readers.length === 0) {
    throw new Error(`Runtime secret ${name} must name one or more readers.`);
  }
  const repeated = readers.find((implementation, index) => readers.indexOf(implementation) !== index);
  if (repeated !== undefined) {
    // Readers are identified by implementation. Runtimes of one implementation
    // for different profiles are a single reader: only one is installed.
    throw new Error(`Runtime secret ${name} lists reader implementation ${repeated} more than once. `
      + 'Per-profile runtimes of the same implementation take one readers entry; it covers whichever profile is installed, and that runtime is the custodian.');
  }
  let custodian: { readonly implementation: string } | { readonly selected: true };
  if (options.custodian !== undefined) {
    const named = applicationProviderPrivateRuntimeFor(options.custodian)?.contract.implementation;
    if (!named || !readers.includes(named)) {
      throw new Error(`Runtime secret ${name} custodian must be one of its readers.`);
    }
    custodian = { implementation: named };
  } else if (readers.length === 1) {
    custodian = { implementation: readers[0] ?? '' };
  } else if (runtimes.every((runtime) => runtime.token === runtimes[0]?.token)) {
    // Different implementations for one provider slot (one per profile): only one
    // is installed, and that one is the custodian.
    custodian = { selected: true };
  } else {
    throw new Error(`Runtime secret ${name} has readers for different providers; name the one whose workload holds the keys with custodian.`);
  }
  const databases = [...state.databases.values()];
  const database = options.database ?? (databases.length === 1 ? databases[0] : undefined);
  if (!database || !state.databases.has(database.name)) {
    throw new Error(`Runtime secret ${name} needs database: the application database that stores its sealed generations.`);
  }
  const retainGenerations = options.retainGenerations ?? 2;
  if (!Number.isSafeInteger(retainGenerations) || retainGenerations < 1 || retainGenerations > 16) {
    throw new Error(`Runtime secret ${name} retainGenerations must be an integer from 1 to 16.`);
  }
  addApplicationGraphNode(state, {
    id: `runtime-secret.${name}`,
    kind: 'runtimeSecret',
    name,
    stability: 'stable',
    value: declaredSchema(() => options.value, `runtimeSecret.${name}.value`),
    retainGenerations,
    database: { name: database.name, nodeId: applicationProviderGraphNodeId('TransactionalDatabase', database.qualification) },
    readers: readers.map((implementation) => ({ implementation })),
    custodian,
  });
  const checked = (value: TValue) => validateMessage(options.value, value, `runtimeSecret.${name}.value`);
  const binding: ApplicationRuntimeSecretBinding<TValue> = ({
    kind: 'applicationRuntimeSecret' as const,
    name,
    async store(value: TValue) {
      return currentWriter(name).store(name, checked(value));
    },
    async rotate(value: TValue) {
      const writer = currentWriter(name);
      if (!(await writer.current(name))) {
        throw new Error(`APPLICATION_RUNTIME_SECRET_ABSENT: runtime secret ${name} has nothing stored to rotate; use store.`);
      }
      return writer.store(name, checked(value));
    },
    async revoke() {
      return currentWriter(name).revoke(name);
    },
  });
  runtimeSecretSchemas.set(binding, options.value);
  for (const operation of [binding, binding.store, binding.rotate, binding.revoke]) {
    Object.defineProperty(operation, runtimeSecretOperationSymbol, { value: name, enumerable: false });
  }
  return Object.freeze(binding);
}

const runtimeSecretOperationSymbol = Symbol.for('archimancy.runtimeSecretOperation');

/** @internal The runtime secret a captured task dependency writes, if any. */
export function applicationRuntimeSecretOperationName(value: unknown): string | undefined {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return undefined;
  const name = Reflect.get(value, runtimeSecretOperationSymbol);
  return typeof name === 'string' ? name : undefined;
}
