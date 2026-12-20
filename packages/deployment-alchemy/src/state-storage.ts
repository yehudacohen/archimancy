import { randomUUID } from "node:crypto";
import { copyFile, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Where an Alchemy state root keeps its files: resource state, stack output
 * and the stack identity claim. The state service, the identity registry and
 * the state import are written once against this seam, so a state root on the
 * local disk and one in an object store behave identically. Paths are strings
 * built by joining {@link root} with the segments the state layout defines.
 */
export interface ApplicationAlchemyStateStorage {
  readonly kind: "filesystem" | "object-store";
  /** The directory or key prefix every path of this root is joined under. */
  readonly root: string;
  /** The text at `path`, or undefined when there is none. */
  readText(path: string): Promise<string | undefined>;
  /** Replaces the text at `path`; a reader never observes a partial write. */
  writeText(path: string, text: string): Promise<void>;
  /** Writes `text` only if nothing is at `path`; false when something is. */
  createText(path: string, text: string): Promise<boolean>;
  remove(path: string): Promise<void>;
  /** Removes every entry at or under `path`. */
  removeTree(path: string): Promise<void>;
  /** File names directly under `directory`, sorted; empty when it does not exist. */
  listFiles(directory: string): Promise<readonly string[]>;
  /** Directory names directly under `directory`, sorted; empty when it does not exist. */
  listDirectories(directory: string): Promise<readonly string[]>;
}

/** A state root: a local directory, or any storage. */
export type ApplicationAlchemyStateLocation = string | ApplicationAlchemyStateStorage;

export function applicationAlchemyStateStorage(location: ApplicationAlchemyStateLocation): ApplicationAlchemyStateStorage {
  return typeof location === "string" ? applicationAlchemyFileStateStorage(location) : location;
}

/** Local files: private directories, atomic replacement, and a `.backup` of the file replaced. */
export function applicationAlchemyFileStateStorage(root: string): ApplicationAlchemyStateStorage {
  return {
    kind: "filesystem",
    root,
    readText: async (path) => {
      try {
        return await readFile(path, "utf8");
      } catch (cause) {
        if (errorCode(cause) === "ENOENT") return undefined;
        throw cause;
      }
    },
    writeText: async (path, text) => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const temporary = `${path}.tmp.${randomUUID()}`;
      try {
        await copyFile(path, `${path}.backup`);
      } catch (cause) {
        if (errorCode(cause) !== "ENOENT") throw cause;
      }
      await writeFile(temporary, text, { mode: 0o600 });
      await rename(temporary, path);
    },
    createText: async (path, text) => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      try {
        const handle = await open(path, "wx", 0o600);
        try {
          await handle.writeFile(text);
          await handle.sync();
        } finally {
          await handle.close();
        }
        return true;
      } catch (cause) {
        if (errorCode(cause) === "EEXIST") return false;
        throw cause;
      }
    },
    remove: (path) => rm(path, { force: true }),
    removeTree: (path) => rm(path, { recursive: true, force: true }),
    listFiles: async (directory) => {
      try {
        return (await readdir(directory, { withFileTypes: true })).filter((entry) => !entry.isDirectory()).map(({ name }) => name).sort();
      } catch (cause) {
        if (errorCode(cause) === "ENOENT") return [];
        throw cause;
      }
    },
    listDirectories: async (directory) => {
      try {
        return (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();
      } catch (cause) {
        if (errorCode(cause) === "ENOENT") return [];
        throw cause;
      }
    },
  };
}

/** @internal The path of a file in the state layout; the same join for every storage. */
export function applicationAlchemyStatePath(storage: ApplicationAlchemyStateStorage, ...segments: readonly string[]): string {
  return join(storage.root, ...segments);
}

function errorCode(cause: unknown): string | undefined {
  return cause && typeof cause === "object" ? String(Reflect.get(cause, "code") ?? "") : undefined;
}
