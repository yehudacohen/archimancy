// Private-key custody backends for runtime secrets.
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  type ApplicationRuntimeSecretKeyCustody,
  applicationRuntimeSecretOpeningKey,
  createApplicationRuntimeSecretKeyMaterial,
} from './runtime-secrets.js';

export type ApplicationRuntimeSecretCustodyCapability = 'create' | 'open' | 'destroy';

const allCapabilities: readonly ApplicationRuntimeSecretCustodyCapability[] = ['create', 'open', 'destroy'];

type KeyTable = Record<string, Record<string, string>>;

function granted(
  table: { read(): Promise<KeyTable>; write(next: KeyTable): Promise<void> },
  capabilities: readonly ApplicationRuntimeSecretCustodyCapability[],
): ApplicationRuntimeSecretKeyCustody {
  const custody: {
    -readonly [Key in keyof ApplicationRuntimeSecretKeyCustody]: ApplicationRuntimeSecretKeyCustody[Key];
  } = {};
  if (capabilities.includes('create')) {
    custody.create = async (secret) => {
      const material = createApplicationRuntimeSecretKeyMaterial();
      const keys = await table.read();
      await table.write({ ...keys, [secret]: { ...(keys[secret] ?? {}), [material.keyId]: material.privateKey } });
      return { keyId: material.keyId, publicKey: material.publicKey };
    };
  }
  if (capabilities.includes('open')) {
    custody.open = async (secret, keyId) => {
      const privateKey = (await table.read())[secret]?.[keyId];
      return privateKey ? applicationRuntimeSecretOpeningKey(privateKey) : undefined;
    };
  }
  if (capabilities.includes('destroy')) {
    custody.destroy = async (secret, keyIds) => {
      const keys = await table.read();
      const remaining = Object.fromEntries(Object.entries(keys[secret] ?? {}).filter(([keyId]) => !keyIds.includes(keyId)));
      const next = { ...keys };
      if (Object.keys(remaining).length === 0) delete next[secret];
      else next[secret] = remaining;
      await table.write(next);
      return Object.keys(remaining).length === 0;
    };
  }
  return Object.freeze(custody);
}

/** Process-memory custody for tests and conformance runs. */
export function createMemoryApplicationRuntimeSecretKeyCustody(
  capabilities: readonly ApplicationRuntimeSecretCustodyCapability[] = allCapabilities,
): ApplicationRuntimeSecretKeyCustody & { readonly retainedKeyCount: (secret: string) => number } {
  let keys: KeyTable = {};
  const custody = granted({ read: async () => keys, write: async (next) => { keys = next; } }, capabilities);
  return Object.freeze({ ...custody, retainedKeyCount: (secret: string) => Object.keys(keys[secret] ?? {}).length });
}

/**
 * Local custody: one JSON file (mode 0600) under the Local application state
 * root. Writes replace the file atomically, so a destroyed key is gone from the
 * file as soon as the call returns. It is never placed in artifact or package
 * roots.
 */
export function createFileApplicationRuntimeSecretKeyCustody(options: {
  readonly path: string;
  readonly capabilities?: readonly ApplicationRuntimeSecretCustodyCapability[];
}): ApplicationRuntimeSecretKeyCustody {
  // Reads need no lock: every write replaces the file atomically. Create and
  // destroy are read-modify-write cycles and run one at a time.
  let queue: Promise<unknown> = Promise.resolve();
  const read = async (): Promise<KeyTable> => {
    let text: string;
    try {
      text = await readFile(options.path, 'utf8');
    } catch (error) {
      if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT') return {};
      throw error;
    }
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('RUNTIME_SECRET_CUSTODY_FILE_INVALID');
    const table: KeyTable = {};
    for (const [secret, keys] of Object.entries(parsed)) {
      if (!keys || typeof keys !== 'object' || Array.isArray(keys)) throw new Error('RUNTIME_SECRET_CUSTODY_FILE_INVALID');
      table[secret] = {};
      for (const [keyId, privateKey] of Object.entries(keys)) {
        if (typeof privateKey !== 'string') throw new Error('RUNTIME_SECRET_CUSTODY_FILE_INVALID');
        table[secret][keyId] = privateKey;
      }
    }
    return table;
  };
  const write = async (next: KeyTable): Promise<void> => {
    await mkdir(dirname(options.path), { recursive: true, mode: 0o700 });
    const temporary = join(dirname(options.path), `.runtime-secret-keys-${randomUUID()}.tmp`);
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(next)}\n`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await chmod(temporary, 0o600);
      await rename(temporary, options.path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  };
  const custody = granted({ read, write }, options.capabilities ?? allCapabilities);
  const serialized = <TArgs extends unknown[], TResult>(operation: (...args: TArgs) => Promise<TResult>) =>
    (...args: TArgs): Promise<TResult> => {
      const run = queue.then(() => operation(...args));
      queue = run.catch(() => undefined);
      return run;
    };
  return Object.freeze({
    ...(custody.create ? { create: serialized(custody.create) } : {}),
    ...(custody.open ? { open: custody.open } : {}),
    ...(custody.destroy ? { destroy: serialized(custody.destroy) } : {}),
  });
}
