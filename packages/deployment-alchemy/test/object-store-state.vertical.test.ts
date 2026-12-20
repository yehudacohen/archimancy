import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PersistedState } from "alchemy/State/State";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it } from "vitest";
import {
  ApplicationStateLockHeldError,
  acquireApplicationObjectStoreLease,
  applicationAlchemyFileStateStorage,
  applicationAlchemyStackIdentity,
  applicationAlchemyStateService,
  applicationObjectStoreRemoteState,
  applicationObjectStoreStateStorage,
  claimApplicationAlchemyStackIdentity,
  createApplicationMemoryObjectStore,
  importApplicationAlchemyState,
} from "../src/index.js";
import { withApplicationAlchemyDeploymentLease, withDeploymentLease } from "../src/deployment-lease.js";
import { assertApplicationAlchemyLeaseIssued } from "../src/lease.js";

const directories: string[] = [];
afterEach(async () => {
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});
const temporaryRoot = async () => {
  const path = await mkdtemp(join(tmpdir(), "archimancy-object-state-"));
  directories.push(path);
  return path;
};

const identity = { key: "stack-one", digest: `sha256:${"a".repeat(64)}` };
const resource = (fqn: string, revision: string): PersistedState => ({
  kind: "resource", resourceType: "Fixture.Thing", namespace: undefined, fqn, logicalId: fqn, instanceId: "inert",
  providerVersion: 1, status: "created", downstream: [], bindings: [], props: { revision }, attr: { ready: true },
});
const coordinates = { stack: "stack-one", stage: "installation" };

describe("state storage conformance: files and an object store behave the same", () => {
  const storages = {
    files: async () => applicationAlchemyFileStateStorage(await temporaryRoot()),
    objects: async () => applicationObjectStoreStateStorage(createApplicationMemoryObjectStore(), "products/notes/prod"),
  };
  for (const [name, make] of Object.entries(storages)) {
    it(`${name}: resource state round-trips, lists, deletes and keeps stack output`, async () => {
      const service = applicationAlchemyStateService({ root: await make() });
      const long = `archimancy://applications/inert/${"qualified%3Aidentity%7C".repeat(30)}`;
      await Effect.runPromise(service.set({ ...coordinates, fqn: "a/one", value: resource("a/one", "1") }));
      await Effect.runPromise(service.set({ ...coordinates, fqn: long, value: resource(long, "2") }));
      await Effect.runPromise(service.set({ ...coordinates, fqn: "a/one", value: resource("a/one", "3") }));
      await Effect.runPromise(service.setOutput({ ...coordinates, value: { ready: true } }));
      expect(await Effect.runPromise(service.get({ ...coordinates, fqn: "a/one" }))).toMatchObject({ props: { revision: "3" } });
      expect(await Effect.runPromise(service.list(coordinates))).toEqual(["a/one", long].sort());
      expect(await Effect.runPromise(service.getOutput(coordinates))).toEqual({ ready: true });
      expect(await Effect.runPromise(service.listStacks())).toEqual(["stack-one"]);
      expect(await Effect.runPromise(service.listStages("stack-one"))).toEqual(["installation"]);
      await Effect.runPromise(service.delete({ ...coordinates, fqn: "a/one" }));
      expect(await Effect.runPromise(service.list(coordinates))).toEqual([long]);
      await Effect.runPromise(service.deleteStack({ stack: "stack-one" }));
      expect(await Effect.runPromise(service.listStacks())).toEqual([]);
    });
    it(`${name}: a plaintext credential is refused before it is stored`, async () => {
      const service = applicationAlchemyStateService({ root: await make() });
      // typecast: the fixture deliberately violates the persisted-state shape with a plaintext credential.
      const leaked = { ...resource("a/secret", "1"), props: { password: "hunter2-hunter2-hunter2" } } as PersistedState;
      await expect(Effect.runPromise(service.set({ ...coordinates, fqn: "a/secret", value: leaked }))).rejects.toThrow();
    });
    it(`${name}: createText is exclusive`, async () => {
      const storage = await make();
      const path = join(storage.root, "identities", "x.json");
      expect(await storage.createText(path, "1")).toBe(true);
      expect(await storage.createText(path, "2")).toBe(false);
      expect(await storage.readText(path)).toBe("1");
    });
  }
});

describe("object store writer lock", () => {
  const lockKey = "products/notes/prod/leases/stack-one.json";

  it("refuses a second concurrent writer and names the holder", async () => {
    const store = createApplicationMemoryObjectStore();
    const first = await acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: "mac:1", ttlMs: 60_000 });
    const second = acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: "pod:2", ttlMs: 60_000 });
    await expect(second).rejects.toBeInstanceOf(ApplicationStateLockHeldError);
    await expect(second).rejects.toThrow(/held by mac:1/);
    await first.release();
    const third = await acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: "pod:2", ttlMs: 60_000 });
    await third.release();
  });

  it("a shared-state lock is an issued lease, so retained migrations run under it", async () => {
    const store = createApplicationMemoryObjectStore();
    const lease = await acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: "mac:1", ttlMs: 60_000 });
    expect(() => assertApplicationAlchemyLeaseIssued(lease)).not.toThrow();
    expect(() => assertApplicationAlchemyLeaseIssued({ ...lease })).toThrow("POSTGRES_RETAINED_MIGRATION_ISSUED_LEASE_REQUIRED");
    await lease.release();
  });

  it("lets exactly one of many simultaneous acquirers win", async () => {
    const store = createApplicationMemoryObjectStore();
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) =>
      acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: `host:${index}`, ttlMs: 60_000 })));
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  });

  it("two concurrent applies: the second refuses and the first still completes", async () => {
    const remote = applicationObjectStoreRemoteState({ store: createApplicationMemoryObjectStore(), prefix: "products/notes/prod" });
    const stack = { ...identity };
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const options = { stateRoot: "/unused", leaseProvider: remote.leaseProvider, leaseTtlMs: 60_000 };
    const first = withDeploymentLease({ ...options, owner: "mac" }, stack, async () => { await gate; return "applied"; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(withDeploymentLease({ ...options, owner: "pod" }, stack, async () => "applied")).rejects.toThrow(/held by mac/);
    release();
    await expect(first).resolves.toBe("applied");
    await expect(withDeploymentLease({ ...options, owner: "pod" }, stack, async () => "applied")).resolves.toBe("applied");
  });

  it("a lapsed lease is reported stale with its owner and age, never taken silently", async () => {
    const store = createApplicationMemoryObjectStore();
    let clock = Date.parse("2026-11-29T00:00:00Z");
    await acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: "mac:1", ttlMs: 60_000, now: () => clock });
    clock += 5 * 60_000;
    const refused = acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: "pod:2", ttlMs: 60_000, now: () => clock });
    await expect(refused).rejects.toMatchObject({ code: "APPLICATION_STATE_LOCK_HELD", stale: true, ageMs: 4 * 60_000 });
    await expect(refused).rejects.toThrow(/stale: mac:1.*--break-lock mac:1/);
  });

  it("--break-lock takes a lock only from the named holder, once, and records the break", async () => {
    const store = createApplicationMemoryObjectStore();
    let clock = Date.parse("2026-11-29T00:00:00Z");
    const dead = await acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: "mac:1", ttlMs: 60_000, now: () => clock });
    clock += 5 * 60_000;
    await expect(acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: "pod:2", ttlMs: 60_000, now: () => clock, breakLock: { owner: "someone-else" } }))
      .rejects.toThrow(/held by mac:1, not someone-else/);
    const reports: string[] = [];
    const taken = await acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: "pod:2", ttlMs: 60_000, now: () => clock, breakLock: { owner: "mac:1" }, report: (line) => reports.push(line) });
    expect(reports[0]).toMatch(/Broke the state lock held by mac:1/);
    expect(JSON.parse((await store.get(lockKey))?.text ?? "").broke).toMatchObject({ owner: "mac:1" });
    // The old holder cannot renew, check currentness, or release over the new one.
    await expect(dead.heartbeat()).rejects.toThrow(/was lost/);
    await expect(dead.assertCurrent?.()).rejects.toThrow(/was lost/);
    await expect(dead.release()).rejects.toThrow(/was lost/);
    await taken.assertCurrent?.();
  });

  it("renewal extends the lease and a lease that runs out cannot be renewed", async () => {
    const store = createApplicationMemoryObjectStore();
    let clock = 1_000_000;
    const lease = await acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: "mac:1", ttlMs: 60_000, now: () => clock });
    clock += 50_000;
    await lease.heartbeat();
    clock += 50_000;
    await lease.assertCurrent?.();
    clock += 20_000;
    await expect(lease.heartbeat()).rejects.toThrow(/ran out/);
  });

  it("refuses a lock record of another identity or a corrupt one", async () => {
    const store = createApplicationMemoryObjectStore();
    await acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: "mac:1", ttlMs: 60_000 });
    await expect(acquireApplicationObjectStoreLease(store, lockKey, { key: "stack-one", digest: `sha256:${"b".repeat(64)}` }, { owner: "x", ttlMs: 1000 })).rejects.toThrow(/different deployment identity/);
    await store.put(lockKey, "{nope");
    await expect(acquireApplicationObjectStoreLease(store, lockKey, identity, { owner: "x", ttlMs: 1000 })).rejects.toThrow(/not valid JSON/);
  });
});

describe("importing a local state root", () => {
  const seed = async () => {
    const root = await temporaryRoot();
    const stack = applicationAlchemyStackIdentity({
      connection: { provider: "kubernetes", cluster: "c", digest: "d" }, application: "notes", controlPlaneNamespace: "ns", instance: "prod", profile: "p",
    }, "direct");
    const local = applicationAlchemyStateService({ root });
    const coords = { stack: stack.key, stage: "installation" };
    const long = `archimancy://applications/inert/${"qualified%3Aidentity%7C".repeat(30)}`;
    await Effect.runPromise(local.set({ ...coords, fqn: "a/one", value: resource("a/one", "1") }));
    await Effect.runPromise(local.set({ ...coords, fqn: "a/one", value: resource("a/one", "2") }));
    await Effect.runPromise(local.set({ ...coords, fqn: long, value: resource(long, "3") }));
    await Effect.runPromise(local.setOutput({ ...coords, value: { ready: true, planDigest: "sha256:1" } }));
    await claimApplicationAlchemyStackIdentity(root, stack);
    return { root, stack, coords, local, long };
  };

  it("copies byte-identical files, never touches the source, and a plan read from it equals the local one", async () => {
    const { root, stack, coords, local, long } = await seed();
    const before = await snapshot(root);
    const store = createApplicationMemoryObjectStore();
    const remote = applicationObjectStoreRemoteState({ store, prefix: "products/notes/prod" });
    const report = await importApplicationAlchemyState({ source: root, destination: remote.storage, leaseProvider: remote.leaseProvider });
    expect(report.written).toBe(report.entries.length);
    expect(report.entries.map(({ path }) => path).some((path) => path.includes(".backup"))).toBe(false);
    // Byte identical.
    for (const entry of report.entries) {
      expect((await store.get(`products/notes/prod/${entry.path}`))?.text).toBe(await readFile(join(root, entry.path), "utf8"));
    }
    expect(await snapshot(root)).toEqual(before);
    // What a plan reads is the same from either root: the resource set, each resource, the output, and the identity claim.
    const imported = applicationAlchemyStateService({ root: remote.storage });
    const listed = await Effect.runPromise(local.list(coords));
    expect(await Effect.runPromise(imported.list(coords))).toEqual(listed);
    for (const fqn of [...listed, long]) {
      expect(await Effect.runPromise(imported.get({ ...coords, fqn }))).toEqual(await Effect.runPromise(local.get({ ...coords, fqn })));
    }
    expect(await Effect.runPromise(imported.getOutput(coords))).toEqual(await Effect.runPromise(local.getOutput(coords)));
    expect(stack.key).toBe(coords.stack);
    // The import leaves the lock released.
    const lock = JSON.parse((await store.get(`products/notes/prod/leases/${stack.key}.json`))?.text ?? "{}");
    expect(lock.releasedAt).toBeDefined();
  });

  it("is idempotent, and a second run writes nothing", async () => {
    const { root } = await seed();
    const remote = applicationObjectStoreRemoteState({ store: createApplicationMemoryObjectStore(), prefix: "p/x" });
    await importApplicationAlchemyState({ source: root, destination: remote.storage, leaseProvider: remote.leaseProvider });
    const again = await importApplicationAlchemyState({ source: root, destination: remote.storage, leaseProvider: remote.leaseProvider });
    expect(again.written).toBe(0);
    expect(again.entries.every(({ action }) => action === "unchanged")).toBe(true);
  });

  it("a dry run lists the writes and writes nothing", async () => {
    const { root } = await seed();
    const store = createApplicationMemoryObjectStore();
    const remote = applicationObjectStoreRemoteState({ store, prefix: "p/x" });
    const report = await importApplicationAlchemyState({ source: root, destination: remote.storage, dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(report.entries.length).toBeGreaterThan(3);
    expect(report.entries.every(({ action }) => action === "write")).toBe(true);
    expect(report.written).toBe(0);
    expect(store.objects.size).toBe(0);
  });

  it("stops before any write when the destination differs, and replaces only with overwrite", async () => {
    const { root, coords } = await seed();
    const store = createApplicationMemoryObjectStore();
    const remote = applicationObjectStoreRemoteState({ store, prefix: "p/x" });
    await importApplicationAlchemyState({ source: root, destination: remote.storage, leaseProvider: remote.leaseProvider });
    const output = `p/x/alchemy-state/${coords.stack}/installation/__stack_output__.json`;
    await store.put(output, JSON.stringify({ changed: true }));
    await expect(importApplicationAlchemyState({ source: root, destination: remote.storage, leaseProvider: remote.leaseProvider })).rejects.toThrow(/differ from the source and nothing was written/);
    expect((await store.get(output))?.text).toContain("changed");
    const replaced = await importApplicationAlchemyState({ source: root, destination: remote.storage, leaseProvider: remote.leaseProvider, overwrite: true });
    expect(replaced.written).toBe(1);
  });

  it("refuses to import while another host holds the writer lock", async () => {
    const { root, stack } = await seed();
    const store = createApplicationMemoryObjectStore();
    const remote = applicationObjectStoreRemoteState({ store, prefix: "p/x" });
    await remote.leaseProvider.acquire({ key: stack.key, digest: stack.digest }, { owner: "pod:9", ttlMs: 60_000 });
    await expect(importApplicationAlchemyState({ source: root, destination: remote.storage, leaseProvider: remote.leaseProvider })).rejects.toThrow(/held by pod:9/);
  });

  it("does not import stray backups or temporary files", async () => {
    const { root, coords } = await seed();
    await writeFile(join(root, "alchemy-state", coords.stack, "installation", "x.json.tmp.123"), "{}");
    const remote = applicationObjectStoreRemoteState({ store: createApplicationMemoryObjectStore(), prefix: "p/x" });
    const report = await importApplicationAlchemyState({ source: root, destination: remote.storage, dryRun: true });
    expect(report.entries.some(({ path }) => path.includes(".tmp.") || path.includes(".backup"))).toBe(false);
    await mkdir(join(root, "leases"), { recursive: true });
    expect(report.entries.some(({ path }) => path.startsWith("leases"))).toBe(false);
  });

  it("imports sibling eks-products machine history files under their remote writer lock", async () => {
    const { root } = await seed();
    const productsRoot = await temporaryRoot();
    const digestHex = "b".repeat(64);
    const filename = `product-${digestHex}.json`;
    const historyText = `${JSON.stringify([{ producer: "alpha", consumer: "beta", client: "reader", revision: 1, status: "active" }])}\n`;
    await writeFile(join(productsRoot, filename), historyText);
    await writeFile(join(productsRoot, `${filename}.tmp.1`), "[]");
    const store = createApplicationMemoryObjectStore();
    const remote = applicationObjectStoreRemoteState({ store, prefix: "p/x" });
    const imported = await importApplicationAlchemyState({
      source: root,
      eksProductsSource: productsRoot,
      destination: remote.storage,
      leaseProvider: remote.leaseProvider,
    });
    expect(imported.entries.some(({ path, action }) => path === `eks-products/${filename}` && action === "write")).toBe(true);
    expect(imported.entries.some(({ path }) => path.includes(".tmp."))).toBe(false);
    expect((await store.get(`p/x/eks-products/${filename}`))?.text).toBe(historyText);
    const lock = JSON.parse((await store.get(`p/x/leases/product-${digestHex}.json`))?.text ?? "{}");
    expect(lock.releasedAt).toBeDefined();
    const again = await importApplicationAlchemyState({
      source: root,
      eksProductsSource: productsRoot,
      destination: remote.storage,
      leaseProvider: remote.leaseProvider,
    });
    expect(again.written).toBe(0);
  });

  it("withApplicationAlchemyDeploymentLease honors a remote leaseProvider", async () => {
    const store = createApplicationMemoryObjectStore();
    const remote = applicationObjectStoreRemoteState({ store, prefix: "p/lease" });
    const held = await remote.leaseProvider.acquire(identity, { owner: "mac:1", ttlMs: 60_000 });
    await expect(withApplicationAlchemyDeploymentLease(
      { stateRoot: "/unused", leaseProvider: remote.leaseProvider, owner: "pod:2" },
      identity,
      async () => "ran",
    )).rejects.toThrow(/held by mac:1/);
    await held.release();
    await expect(withApplicationAlchemyDeploymentLease(
      { stateRoot: "/unused", leaseProvider: remote.leaseProvider, owner: "pod:2" },
      identity,
      async () => "ran",
    )).resolves.toBe("ran");
  });
});

async function snapshot(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path); else result[path.slice(root.length)] = await readFile(path, "utf8");
    }
  };
  await walk(root);
  return result;
}
