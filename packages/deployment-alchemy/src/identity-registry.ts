// typecast-file-boundary: persisted identity claims are unknown JSON until the complete versioned structural checks below establish their narrow protocol shape.
import type { ApplicationAlchemyStackIdentity } from "./identity.js";
import { type ApplicationAlchemyStateLocation, applicationAlchemyStatePath, applicationAlchemyStateStorage } from "./state-storage.js";

export interface ApplicationAlchemyStackIdentityClaim {
  readonly version: 1 | 2;
  readonly key: string;
  readonly digest: string;
  readonly canonical: string;
  readonly strategy?: string;
}

/** Reads an identity claim without upgrading or otherwise mutating it. */
export async function inspectApplicationAlchemyStackIdentityClaim(
  root: ApplicationAlchemyStateLocation,
  stack: ApplicationAlchemyStackIdentity,
): Promise<ApplicationAlchemyStackIdentityClaim | undefined> {
  const storage = applicationAlchemyStateStorage(root);
  const path = applicationAlchemyStatePath(storage, "identities", `${stack.key}.json`);
  const source = await storage.readText(path);
  const existing = source === undefined ? undefined : JSON.parse(source) as unknown;
  if (existing === undefined) return undefined;
  if (
    !existing
    || typeof existing !== "object"
    || (Reflect.get(existing, "version") !== 1 && Reflect.get(existing, "version") !== 2)
    || typeof Reflect.get(existing, "key") !== "string"
    || typeof Reflect.get(existing, "digest") !== "string"
    || typeof Reflect.get(existing, "canonical") !== "string"
  ) {
    throw new Error(`Alchemy Stack identity claim ${path} is corrupt.`);
  }
  const strategy = Reflect.get(existing, "strategy");
  if (strategy !== undefined && typeof strategy !== "string") {
    throw new Error(`Alchemy Stack identity claim ${path} has an invalid strategy.`);
  }
  return {
    version: Reflect.get(existing, "version") as 1 | 2,
    key: String(Reflect.get(existing, "key")),
    digest: String(Reflect.get(existing, "digest")),
    canonical: String(Reflect.get(existing, "canonical")),
    ...(strategy ? { strategy } : {}),
  };
}

export async function claimApplicationAlchemyStackIdentity(
  root: ApplicationAlchemyStateLocation,
  stack: ApplicationAlchemyStackIdentity,
): Promise<void> {
  const storage = applicationAlchemyStateStorage(root);
  const path = applicationAlchemyStatePath(storage, "identities", `${stack.key}.json`);
  const record = JSON.stringify({
    version: 2,
    key: stack.key,
    digest: stack.digest,
    canonical: stack.canonical,
    identity: stack.identity,
    strategy: stack.strategy,
  });
  if (await storage.createText(path, record)) return;
  const existingText = await storage.readText(path);
  if (existingText === undefined) throw new Error(`Alchemy Stack identity claim ${path} disappeared while it was being claimed.`);
  const existing: unknown = JSON.parse(existingText);
  if (
    existing &&
    typeof existing === "object" &&
    Reflect.get(existing, "version") === 1 &&
    Reflect.get(existing, "key") === stack.key &&
    Reflect.get(existing, "digest") === stack.digest &&
    Reflect.get(existing, "canonical") === stack.canonical
  ) {
    if (stack.strategy !== "kro") {
      throw new Error(
        `Alchemy Stack key ${stack.key} predates strategy claims and can only be adopted as kro; use a distinct installation identity for direct mode.`,
      );
    }
    await storage.writeText(path, record);
    return;
  }
  if (
    !existing ||
    typeof existing !== "object" ||
    Reflect.get(existing, "version") !== 2 ||
    Reflect.get(existing, "key") !== stack.key ||
    Reflect.get(existing, "digest") !== stack.digest ||
    Reflect.get(existing, "canonical") !== stack.canonical ||
    Reflect.get(existing, "strategy") !== stack.strategy
  ) {
    throw new Error(
      `Alchemy Stack key ${stack.key} is already claimed by a different identity, deployment strategy, or corrupt record.`,
    );
  }
}

/**
 * Releases the reverse identity claim after the corresponding Alchemy stack
 * has reached its terminal destroyed state. Callers must hold the deployment
 * lease: removing this claim while resources or state remain would allow a
 * different strategy to adopt the same physical installation.
 */
export async function releaseApplicationAlchemyStackIdentity(
  root: ApplicationAlchemyStateLocation,
  stack: ApplicationAlchemyStackIdentity,
): Promise<void> {
  const storage = applicationAlchemyStateStorage(root);
  const path = applicationAlchemyStatePath(storage, "identities", `${stack.key}.json`);
  const existing = await inspectApplicationAlchemyStackIdentityClaim(root, stack);
  if (existing === undefined) return;
  if (
    existing.key !== stack.key
    || existing.digest !== stack.digest
    || existing.canonical !== stack.canonical
    || (existing.version === 2 && existing.strategy !== stack.strategy)
  ) {
    throw new Error(
      `Alchemy Stack identity claim ${path} changed before it could be released.`,
    );
  }
  await storage.remove(path);
}

/**
 * Verifies that a stack identity is either unclaimed or already claimed by the
 * same deployment without creating or upgrading durable state. Planning uses
 * this boundary so a read-only preview cannot leave half of an identity/state
 * pair behind.
 */
export async function assertApplicationAlchemyStackIdentityAvailable(
  root: ApplicationAlchemyStateLocation,
  stack: ApplicationAlchemyStackIdentity,
): Promise<void> {
  const storage = applicationAlchemyStateStorage(root);
  const path = applicationAlchemyStatePath(storage, "identities", `${stack.key}.json`);
  const source = await storage.readText(path);
  const existing = source === undefined ? undefined : JSON.parse(source) as unknown;
  if (existing === undefined) return;
  if (
    existing
    && typeof existing === "object"
    && Reflect.get(existing, "version") === 1
    && Reflect.get(existing, "key") === stack.key
    && Reflect.get(existing, "digest") === stack.digest
    && Reflect.get(existing, "canonical") === stack.canonical
  ) {
    if (stack.strategy !== "kro") {
      throw new Error(
        `Alchemy Stack key ${stack.key} predates strategy claims and can only be adopted as kro; use a distinct installation identity for direct mode.`,
      );
    }
    return;
  }
  if (
    !existing
    || typeof existing !== "object"
    || Reflect.get(existing, "version") !== 2
    || Reflect.get(existing, "key") !== stack.key
    || Reflect.get(existing, "digest") !== stack.digest
    || Reflect.get(existing, "canonical") !== stack.canonical
    || Reflect.get(existing, "strategy") !== stack.strategy
  ) {
    throw new Error(
      `Alchemy Stack key ${stack.key} is already claimed by a different identity, deployment strategy, or corrupt record.`,
    );
  }
}
