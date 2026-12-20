import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { applicationAwsS3RemoteState, createApplicationAwsS3ObjectStore } from "../src/index.js";

interface Stored { body: string; etag: string }
interface FakeS3 { readonly url: string; readonly objects: Map<string, Stored>; readonly requests: { method: string; path: string; headers: IncomingMessage["headers"] }[]; versioning: string; encrypted: boolean; close(): Promise<void> }

const servers: FakeS3[] = [];
afterEach(async () => { for (const server of servers.splice(0)) await server.close(); });

async function fakeS3(bucket: string): Promise<FakeS3> {
  const objects = new Map<string, Stored>();
  const requests: FakeS3["requests"] = [];
  const state = { versioning: "Enabled", encrypted: true };
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://fake");
      // Path-style: /<bucket>/<key>; virtual-hosted: <bucket>.host/<key>.
      const hosted = (request.headers.host ?? "").startsWith(`${bucket}.`);
      const path = decodeURIComponent(url.pathname);
      const key = hosted ? path.replace(/^\//, "") : path.replace(new RegExp(`^/${bucket}/?`), "");
      requests.push({ method: request.method ?? "", path: url.pathname + url.search, headers: request.headers });
      const send = (status: number, body = "", headers: Record<string, string> = {}) => { response.writeHead(status, { "content-type": "application/xml", ...headers }); response.end(body); };
      const error = (status: number, code: string) => send(status, `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);
      const body = Buffer.concat(chunks).toString("utf8");
      if (key === "" && url.searchParams.has("versioning")) return send(200, `<VersioningConfiguration><Status>${state.versioning}</Status></VersioningConfiguration>`);
      if (key === "" && url.searchParams.has("encryption")) {
        return send(200, state.encrypted
          ? "<ServerSideEncryptionConfiguration><Rule><ApplyServerSideEncryptionByDefault><SSEAlgorithm>AES256</SSEAlgorithm></ApplyServerSideEncryptionByDefault></Rule></ServerSideEncryptionConfiguration>"
          : "<ServerSideEncryptionConfiguration></ServerSideEncryptionConfiguration>");
      }
      if (key === "" && request.method === "HEAD") return send(200);
      if (key === "" && request.method === "GET") {
        const prefix = url.searchParams.get("prefix") ?? "";
        const keys = [...objects.keys()].filter((candidate) => candidate.startsWith(prefix)).sort();
        return send(200, `<ListBucketResult><Name>${bucket}</Name><Prefix>${prefix}</Prefix><KeyCount>${keys.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>${keys.map((entry) => `<Contents><Key>${entry}</Key></Contents>`).join("")}</ListBucketResult>`);
      }
      if (request.method === "GET") {
        const found = objects.get(key);
        return found ? send(200, found.body, { etag: found.etag, "content-type": "application/json" }) : error(404, "NoSuchKey");
      }
      if (request.method === "PUT") {
        const found = objects.get(key);
        if (request.headers["if-none-match"] === "*" && found) return error(412, "PreconditionFailed");
        const ifMatch = request.headers["if-match"];
        if (ifMatch !== undefined && found?.etag !== ifMatch) return error(412, "PreconditionFailed");
        const etag = `"${createHash("md5").update(body).digest("hex")}"`;
        objects.set(key, { body, etag });
        return send(200, "", { etag });
      }
      if (request.method === "DELETE") { objects.delete(key); return send(204); }
      return error(400, "InvalidRequest");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const fake: FakeS3 = {
    // typecast: a server listening on a port reports an address object.
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    objects,
    requests,
    get versioning() { return state.versioning; },
    set versioning(value: string) { state.versioning = value; },
    get encrypted() { return state.encrypted; },
    set encrypted(value: boolean) { state.encrypted = value; },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  servers.push(fake);
  return fake;
}

const authority = (endpoint: string) => ({
  accountId: "123456789012", region: "us-east-1", endpoint,
  environment: { AWS_ACCESS_KEY_ID: "test", AWS_SECRET_ACCESS_KEY: "test" },
});

describe("S3 object store", () => {
  it("honours conditional puts, lists by prefix and deletes", async () => {
    const fake = await fakeS3("state-bucket");
    const store = createApplicationAwsS3ObjectStore(authority(fake.url), "state-bucket");
    const created = await store.put("p/a.json", "one", { absent: true });
    expect(created?.version).toBeTruthy();
    expect(await store.put("p/a.json", "two", { absent: true })).toBeUndefined();
    expect(await store.put("p/a.json", "stale", { version: '"not-the-etag"' })).toBeUndefined();
    const replaced = await store.put("p/a.json", "two", { version: created?.version ?? "" });
    expect(replaced).toBeDefined();
    expect(await store.get("p/a.json")).toEqual({ text: "two", version: replaced?.version });
    await store.put("p/b.json", "b");
    await store.put("q/c.json", "c");
    expect(await store.list("p/")).toEqual(["p/a.json", "p/b.json"]);
    await store.delete("p/a.json");
    expect(await store.get("p/a.json")).toBeUndefined();
    // Writes leave encryption to the bucket default, so a platform KMS key is never overridden.
    expect(fake.requests.filter(({ method }) => method === "PUT").every(({ headers }) => headers["x-amz-server-side-encryption"] === undefined)).toBe(true);
  });

  it("refuses a bucket without versioning or encryption, and creates nothing", async () => {
    const unversioned = await fakeS3("state-bucket");
    unversioned.versioning = "Suspended";
    await expect(createApplicationAwsS3ObjectStore(authority(unversioned.url), "state-bucket").get("k")).rejects.toThrow(/STATE_BUCKET_NOT_VERSIONED/);
    const unencrypted = await fakeS3("state-bucket");
    unencrypted.encrypted = false;
    await expect(createApplicationAwsS3ObjectStore(authority(unencrypted.url), "state-bucket").put("k", "v")).rejects.toThrow(/STATE_BUCKET_NOT_ENCRYPTED/);
    expect(unversioned.objects.size + unencrypted.objects.size).toBe(0);
    expect([...unversioned.requests, ...unencrypted.requests].some(({ method, path }) => method === "PUT" && !path.includes("?"))).toBe(false);
  });

  it("two hosts racing for the writer lock through S3: one wins, the other is told who holds it", async () => {
    const fake = await fakeS3("state-bucket");
    const identity = { key: "stack-one", digest: `sha256:${"a".repeat(64)}` };
    const host = (name: string) => applicationAwsS3RemoteState(authority(fake.url), { bucket: "state-bucket", prefix: "products/notes/prod" }).leaseProvider.acquire(identity, { owner: name, ttlMs: 60_000 });
    const results = await Promise.allSettled([host("mac:1"), host("pod:2")]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    // typecast: find narrows to the rejected result by construction.
    const refused = results.find(({ status }) => status === "rejected") as PromiseRejectedResult;
    expect(String(refused.reason)).toMatch(/held by (mac:1|pod:2)/);
    expect([...fake.objects.keys()]).toEqual(["products/notes/prod/leases/stack-one.json"]);
  });
});
