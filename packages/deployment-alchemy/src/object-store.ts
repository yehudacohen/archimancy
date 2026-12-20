import { createHash } from "node:crypto";
import type { ApplicationAlchemyStateStorage } from "./state-storage.js";

/** A stored object as read: its text and the version tag a conditional write can match. */
export interface ApplicationObject {
  readonly text: string;
  readonly version: string;
}

/** The condition of a write: no object may exist, or the object must still be this version. */
export type ApplicationObjectCondition = { readonly absent: true } | { readonly version: string };

/**
 * The few object operations Alchemy state and its writer lock need. S3 is the
 * maintained implementation; the in-memory one is the conformance reference.
 * A conditional write must be atomic: of two writers that both saw the same
 * version, exactly one succeeds.
 */
export interface ApplicationObjectStore {
  get(key: string): Promise<ApplicationObject | undefined>;
  /** The new version, or undefined when the condition did not hold. */
  put(key: string, text: string, condition?: ApplicationObjectCondition): Promise<{ readonly version: string } | undefined>;
  delete(key: string): Promise<void>;
  /** Every key under `prefix`, sorted. */
  list(prefix: string): Promise<readonly string[]>;
}

/** @internal The version tag of a text, as a content digest. */
export function applicationObjectVersion(text: string): string {
  return `"${createHash("md5").update(text).digest("hex")}"`;
}

/** An in-process object store with S3's conditional-write semantics. */
export function createApplicationMemoryObjectStore(): ApplicationObjectStore & { readonly objects: ReadonlyMap<string, ApplicationObject> } {
  const objects = new Map<string, ApplicationObject>();
  let counter = 0;
  return {
    objects,
    get: async (key) => objects.get(key),
    put: async (key, text, condition) => {
      const existing = objects.get(key);
      if (condition) {
        if ("absent" in condition ? existing !== undefined : existing?.version !== condition.version) return undefined;
      }
      // A rewrite of identical text still changes the version, as a new S3 object version would.
      const version = `${applicationObjectVersion(text)}#${++counter}`;
      objects.set(key, { text, version });
      return { version };
    },
    delete: async (key) => { objects.delete(key); },
    list: async (prefix) => [...objects.keys()].filter((key) => key.startsWith(prefix)).sort(),
  };
}

/**
 * Alchemy state files over an object store, under `<root>/...`. Directories
 * are key prefixes, so an empty directory does not exist.
 */
export function applicationObjectStoreStateStorage(store: ApplicationObjectStore, root: string): ApplicationAlchemyStateStorage {
  const normalized = root.replace(/^\/+|\/+$/g, "");
  if (!normalized) throw new Error("Object store state needs a non-empty prefix; a bucket root must not hold state directly.");
  const under = (directory: string) => `${directory.replace(/\/+$/, "")}/`;
  const children = async (directory: string) => {
    const prefix = under(directory);
    const files = new Set<string>();
    const directories = new Set<string>();
    for (const key of await store.list(prefix)) {
      const rest = key.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash < 0) files.add(rest); else directories.add(rest.slice(0, slash));
    }
    return { files: [...files].sort(), directories: [...directories].sort() };
  };
  return {
    kind: "object-store",
    root: normalized,
    readText: async (path) => (await store.get(path))?.text,
    writeText: async (path, text) => { await store.put(path, text); },
    createText: async (path, text) => (await store.put(path, text, { absent: true })) !== undefined,
    remove: (path) => store.delete(path),
    removeTree: async (path) => {
      await store.delete(path);
      for (const key of await store.list(under(path))) await store.delete(key);
    },
    listFiles: async (directory) => (await children(directory)).files,
    listDirectories: async (directory) => (await children(directory)).directories,
  };
}
