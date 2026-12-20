import { createHash } from "node:crypto";
import { join, relative } from "node:path";
import { reviveState } from "alchemy/State/StateEncoding";
import type { ApplicationAlchemyLeaseProvider } from "./remote-state.js";
import { assertCredentialSafeState } from "./state-credential-guard.js";
import { type ApplicationAlchemyStateLocation, type ApplicationAlchemyStateStorage, applicationAlchemyStatePath, applicationAlchemyStateStorage } from "./state-storage.js";

export interface ApplicationAlchemyStateImportOptions {
  /** The existing state root, normally a local directory. It is only read. */
  readonly source: ApplicationAlchemyStateLocation;
  /** Optional sibling directory holding EKS product machine-history JSON files (`product-<digest>.json`). */
  readonly eksProductsSource?: ApplicationAlchemyStateLocation;
  readonly destination: ApplicationAlchemyStateStorage;
  /** Takes each stack's writer lock while it is written; required unless `dryRun`. */
  readonly leaseProvider?: ApplicationAlchemyLeaseProvider;
  readonly owner?: string;
  /** List what would be written and touch nothing. */
  readonly dryRun?: boolean;
  /** Replace destination files that differ from the source. Without it a differing file stops the import. */
  readonly overwrite?: boolean;
  /** Limit the import to one stack key. */
  readonly stack?: string;
}

export interface ApplicationAlchemyStateImportEntry {
  /** The file's path below the state root, for example `alchemy-state/<stack>/<stage>/<resource>.json`. */
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly action: "write" | "replace" | "unchanged" | "conflict";
}

export interface ApplicationAlchemyStateImportReport {
  readonly dryRun: boolean;
  readonly entries: readonly ApplicationAlchemyStateImportEntry[];
  readonly written: number;
  readonly unchanged: number;
}

/**
 * Copies the files of one Alchemy state root (resource state, stack output
 * and identity claims) into another storage, byte for byte. It is idempotent:
 * a file already there with the same digest is left alone, and a differing
 * one stops the run before any write unless `overwrite` is set. Every write is
 * read back and its digest checked. The source is never modified or deleted,
 * and its leases and `.backup` files are not copied.
 */
export async function importApplicationAlchemyState(options: ApplicationAlchemyStateImportOptions): Promise<ApplicationAlchemyStateImportReport> {
  const source = applicationAlchemyStateStorage(options.source);
  const destination = options.destination;
  const sourceState = applicationAlchemyStatePath(source, "alchemy-state");
  const stacks = (await source.listDirectories(sourceState)).filter((stack) => options.stack === undefined || stack === options.stack);
  if (options.stack !== undefined && stacks.length === 0) throw new Error(`State import: the source has no stack ${options.stack}.`);
  const files: { readonly stack: string; readonly sourceStorage: ApplicationAlchemyStateStorage; readonly path: string; readonly relativePath: string }[] = [];
  for (const stack of stacks) {
    for (const stage of await source.listDirectories(join(sourceState, stack))) {
      const directory = join(sourceState, stack, stage);
      for (const name of await source.listFiles(directory)) {
        if (name.endsWith(".json") && !name.includes(".backup.") && !name.includes(".tmp.")) {
          const path = join(directory, name);
          files.push({ stack, sourceStorage: source, path, relativePath: relative(source.root, path) });
        }
      }
    }
    const identity = applicationAlchemyStatePath(source, "identities", `${stack}.json`);
    if (await source.readText(identity) !== undefined) {
      files.push({ stack, sourceStorage: source, path: identity, relativePath: relative(source.root, identity) });
    }
  }
  const productKeys: { readonly key: string; readonly digest: string }[] = [];
  if (options.eksProductsSource !== undefined && options.stack === undefined) {
    const productSource = applicationAlchemyStateStorage(options.eksProductsSource);
    for (const name of await productSource.listFiles(productSource.root)) {
      const match = /^product-([a-f0-9]{64})\.json$/u.exec(name);
      if (!match?.[1]) continue;
      const key = `product-${match[1]}`;
      productKeys.push({ key, digest: `sha256:${match[1]}` });
      files.push({ stack: key, sourceStorage: productSource, path: join(productSource.root, name), relativePath: join("eks-products", name) });
    }
  }
  const texts = new Map<string, string>();
  const entries: ApplicationAlchemyStateImportEntry[] = [];
  for (const { sourceStorage, path, relativePath } of files) {
    const text = await sourceStorage.readText(path);
    if (text === undefined) throw new Error(`State import: ${path} disappeared while it was being read.`);
    if (!text.trim()) throw new Error(`State import: ${path} is empty or truncated.`);
    const parsed: unknown = JSON.parse(text, reviveState);
    if (relativePath.startsWith("alchemy-state")) assertCredentialSafeState(parsed);
    if (relativePath.startsWith("eks-products/") && !Array.isArray(parsed)) {
      throw new Error(`State import: ${path} must contain a JSON array of product machine-identity history entries.`);
    }
    const target = join(destination.root, relativePath);
    const existing = await destination.readText(target);
    const sha256 = digest(text);
    const action = existing === undefined ? "write" : digest(existing) === sha256 ? "unchanged" : options.overwrite ? "replace" : "conflict";
    texts.set(relativePath, text);
    entries.push({ path: relativePath, sha256, bytes: Buffer.byteLength(text), action });
  }
  const conflicts = entries.filter(({ action }) => action === "conflict");
  if (conflicts.length > 0) {
    throw new Error(`State import: ${conflicts.length} file(s) in the destination differ from the source and nothing was written: ${conflicts.slice(0, 8).map(({ path }) => path).join(", ")}${conflicts.length > 8 ? ", ..." : ""}. `
      + "The destination has changed since the source was taken; review it, or rerun with --overwrite to replace them.");
  }
  const pending = entries.filter(({ action }) => action === "write" || action === "replace");
  if (!options.dryRun && pending.length > 0) {
    const leaseProvider = options.leaseProvider;
    if (!leaseProvider) throw new Error("State import needs the destination's lease provider so it can hold the writer lock while it writes.");
    const writeWithLease = async (leaseIdentity: { readonly key: string; readonly digest: string }, mine: readonly ApplicationAlchemyStateImportEntry[]) => {
      if (mine.length === 0) return;
      const lease = await leaseProvider.acquire(leaseIdentity, { owner: options.owner ?? `state-import:${process.pid}`, ttlMs: 10 * 60_000 });
      try {
        for (const entry of mine) {
          // typecast: every pending entry's text was stored when it was read above.
          const text = texts.get(entry.path) as string;
          const target = join(destination.root, entry.path);
          await lease.assertCurrent?.();
          await destination.writeText(target, text);
          const back = await destination.readText(target);
          if (back === undefined || digest(back) !== entry.sha256) throw new Error(`State import: ${entry.path} read back with a different digest than was written.`);
        }
      } finally {
        await lease.release();
      }
    };
    for (const stack of stacks) {
      const mine = pending.filter(({ path }) => stackOf(path) === stack);
      if (mine.length === 0) continue;
      const claim = texts.get(join("identities", `${stack}.json`));
      const digestValue = claim === undefined ? undefined : identityDigest(claim);
      if (!digestValue) throw new Error(`State import: stack ${stack} has no identity claim in the source, so its writer lock cannot be taken. Apply it once locally first.`);
      await writeWithLease({ key: stack, digest: digestValue }, mine);
    }
    for (const product of productKeys) {
      const mine = pending.filter(({ path }) => path === join("eks-products", `${product.key}.json`));
      await writeWithLease(product, mine);
    }
  }
  return {
    dryRun: options.dryRun === true,
    entries,
    written: options.dryRun ? 0 : pending.length,
    unchanged: entries.length - pending.length,
  };
}

function stackOf(path: string): string | undefined {
  const [area, second] = path.split("/");
  return area === "alchemy-state" ? second : area === "identities" ? second?.replace(/\.json$/, "") : undefined;
}

function identityDigest(claim: string): string | undefined {
  const value: unknown = JSON.parse(claim);
  const found = value && typeof value === "object" ? Reflect.get(value, "digest") : undefined;
  return typeof found === "string" ? found : undefined;
}

function digest(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}
