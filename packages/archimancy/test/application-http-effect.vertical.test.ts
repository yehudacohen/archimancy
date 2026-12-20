// typecast-file-boundary: test harnesses simulate PostgreSQL rows and ephemeral TLS certificates.

import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ApplicationHttpEffectConflictError,
  ApplicationHttpEffectTransportError,
  applicationHttpEffectRequestDigest,
  createDeterministicHttpEffectJournalStore,
  createJournalledHttpEffectRuntime,
  runApplicationHttpEffectConformance,
} from '../src/application-http-effect.js';
import {
  createNodeHttpEffectTransport,
  createPostgresHttpEffectJournalStore,
} from '../src/http-effect-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

const servers: (HttpServer | HttpsServer)[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function listen(server: HttpServer | HttpsServer): Promise<number> {
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  return address.port;
}

function createSelfSignedLocalhostCertificate(): { readonly key: string; readonly cert: string; readonly fingerprint256: string } {
  const dir = mkdtempSync(join(tmpdir(), 'archimancy-http-effect-tls-'));
  tempDirs.push(dir);
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-days',
    '1',
    '-nodes',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ], { stdio: 'ignore' });
  const key = readFileSync(keyPath, 'utf8');
  const cert = readFileSync(certPath, 'utf8');
  const fingerprint256 = new X509Certificate(cert).fingerprint256;
  return { key, cert, fingerprint256 };
}

function createSignedLocalhostCertificateChain(): {
  readonly rootCert: string;
  readonly intermediateCert: string;
  readonly leafCert: string;
  readonly leafKey: string;
  readonly expectedLeafSpkiHash: string;
  readonly expectedChainHash: string;
} {
  const dir = mkdtempSync(join(tmpdir(), 'archimancy-http-effect-chain-'));
  tempDirs.push(dir);
  const rootKeyPath = join(dir, 'root.key.pem');
  const rootCertPath = join(dir, 'root.cert.pem');
  const interKeyPath = join(dir, 'inter.key.pem');
  const interCsrPath = join(dir, 'inter.csr.pem');
  const interCertPath = join(dir, 'inter.cert.pem');
  const interExtPath = join(dir, 'inter.ext');
  const leafKeyPath = join(dir, 'leaf.key.pem');
  const leafCsrPath = join(dir, 'leaf.csr.pem');
  const leafCertPath = join(dir, 'leaf.cert.pem');
  const leafExtPath = join(dir, 'leaf.ext');

  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-keyout', rootKeyPath, '-out', rootCertPath,
    '-days', '1', '-nodes', '-subj', '/CN=Neutral Root CA',
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
  ], { stdio: 'ignore' });

  execFileSync('openssl', [
    'req', '-newkey', 'rsa:2048', '-keyout', interKeyPath, '-out', interCsrPath,
    '-nodes', '-subj', '/CN=Neutral Intermediate CA',
  ], { stdio: 'ignore' });
  writeFileSync(interExtPath, 'basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\n');
  execFileSync('openssl', [
    'x509', '-req', '-in', interCsrPath, '-CA', rootCertPath, '-CAkey', rootKeyPath, '-CAcreateserial',
    '-out', interCertPath, '-days', '1', '-extfile', interExtPath,
  ], { stdio: 'ignore' });

  execFileSync('openssl', [
    'req', '-newkey', 'rsa:2048', '-keyout', leafKeyPath, '-out', leafCsrPath,
    '-nodes', '-subj', '/CN=localhost',
  ], { stdio: 'ignore' });
  writeFileSync(leafExtPath, 'basicConstraints=CA:FALSE\nsubjectAltName=DNS:localhost,IP:127.0.0.1\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n');
  execFileSync('openssl', [
    'x509', '-req', '-in', leafCsrPath, '-CA', interCertPath, '-CAkey', interKeyPath, '-CAcreateserial',
    '-out', leafCertPath, '-days', '1', '-extfile', leafExtPath,
  ], { stdio: 'ignore' });

  const rootCert = readFileSync(rootCertPath, 'utf8');
  const intermediateCert = readFileSync(interCertPath, 'utf8');
  const leafCert = readFileSync(leafCertPath, 'utf8');
  const leafKey = readFileSync(leafKeyPath, 'utf8');
  const leafX509 = new X509Certificate(leafCert);
  const intermediateX509 = new X509Certificate(intermediateCert);
  const expectedLeafSpkiHash = createHash('sha256')
    .update(leafX509.publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');
  const chainHash = createHash('sha256');
  for (const der of [leafX509.raw, intermediateX509.raw]) {
    const len = Buffer.allocUnsafe(4);
    len.writeUInt32BE(der.byteLength, 0);
    chainHash.update(len);
    chainHash.update(der);
  }
  return {
    rootCert,
    intermediateCert,
    leafCert,
    leafKey,
    expectedLeafSpkiHash,
    expectedChainHash: chainHash.digest('hex'),
  };
}

function createFakePostgresSql(options: { readonly tablePresent: boolean }): {
  readonly sql: ApplicationPostgresSql;
  readonly statements: string[];
  readonly companionRows: Map<string, string>;
} {
  const statements: string[] = [];
  let rowsByAttemptId = new Map<string, Record<string, unknown>>();
  let companionRows = new Map<string, string>();

  const execUnsafe = async (query: string, params: readonly unknown[] = []): Promise<Record<string, unknown>[]> => {
    statements.push(query);
    if (/to_regclass/iu.test(query)) {
      return [{ present: options.tablePresent ? 1 : 0 }];
    }
    if (/pg_advisory_xact_lock/iu.test(query)) {
      return [{ pg_advisory_xact_lock: '' }];
    }
    if (/INSERT INTO companion_records/iu.test(query)) {
      companionRows.set(String(params[0]), String(params[1]));
      return [{ id: params[0], value: params[1] }];
    }
    if (/SELECT \* FROM archimancy_http_effect_attempts\s+WHERE scope = \$1 AND idempotency_key = \$2/iu.test(query)) {
      const [scope, idempotencyKey] = params;
      return [...rowsByAttemptId.values()]
        .filter((row) => row.scope === scope && row.idempotency_key === idempotencyKey)
        .sort((left, right) => Number(left.attempt_number) - Number(right.attempt_number));
    }
    if (/SELECT \* FROM archimancy_http_effect_attempts WHERE attempt_id = \$1/iu.test(query)) {
      const row = rowsByAttemptId.get(String(params[0]));
      return row ? [row] : [];
    }
    if (/INSERT INTO archimancy_http_effect_attempts/iu.test(query)) {
      const row: Record<string, unknown> = {
        attempt_id: params[0],
        scope: params[1],
        idempotency_key: params[2],
        attempt_number: params[3],
        request_digest: params[4],
        method: params[5],
        url: params[6],
        request_headers: params[7],
        request_body_sha256: params[8],
        request_body_size_bytes: params[9],
        status: 'pending',
        started_at: params[10],
        completed_at: null,
        duration_ms: null,
        response_status: null,
        response_status_text: null,
        response_headers: null,
        response_body: null,
        response_body_sha256: null,
        response_body_size_bytes: null,
        tls_peer: null,
        remote_address: null,
        remote_port: null,
        failure: null,
        metadata: params[11],
      };
      rowsByAttemptId.set(String(row.attempt_id), row);
      return [row];
    }
    if (/UPDATE archimancy_http_effect_attempts\s+SET status = 'completed'/iu.test(query)) {
      const existing = rowsByAttemptId.get(String(params[0]));
      const allowsIndeterminate = /status IN \('pending', 'indeterminate'\)|status = 'indeterminate'/iu.test(query);
      const allowedStatus = allowsIndeterminate
        ? existing?.status === 'pending' || existing?.status === 'indeterminate'
        : existing?.status === 'pending';
      if (!existing || !allowedStatus) return [];
      const isCompanionOperation = !/response_status =/iu.test(query);
      const updated: Record<string, unknown> = isCompanionOperation
        ? {
            ...existing,
            status: 'completed',
            completed_at: params[1],
            duration_ms: params[2],
            response_body: params[3],
            response_body_sha256: params[4],
            response_body_size_bytes: params[5],
            metadata: params[6] ?? existing.metadata,
            failure: null,
          }
        : {
            ...existing,
            status: 'completed',
            completed_at: params[1],
            duration_ms: params[2],
            response_status: params[3],
            response_status_text: params[4],
            response_headers: params[5],
            response_body: params[6],
            response_body_sha256: params[7],
            response_body_size_bytes: params[8],
            tls_peer: params[9],
            remote_address: params[10],
            remote_port: params[11],
            metadata: params[12] ?? existing.metadata,
            failure: null,
          };
      rowsByAttemptId.set(String(existing.attempt_id), updated);
      return [updated];
    }
    if (/UPDATE archimancy_http_effect_attempts\s+SET status = 'failed'/iu.test(query)) {
      const existing = rowsByAttemptId.get(String(params[0]));
      const allowsIndeterminate = /status IN \('pending', 'indeterminate'\)|status = 'indeterminate'/iu.test(query);
      const allowedStatus = allowsIndeterminate
        ? existing?.status === 'pending' || existing?.status === 'indeterminate'
        : existing?.status === 'pending';
      if (!existing || !allowedStatus) return [];
      const updated: Record<string, unknown> = {
        ...existing,
        status: 'failed',
        completed_at: params[1],
        duration_ms: params[2],
        failure: params[3],
        response_status: params[4],
        response_status_text: params[5],
        response_headers: params[6],
        response_body: params[7],
        response_body_sha256: params[8],
        response_body_size_bytes: params[9],
        tls_peer: params[10],
        remote_address: params[11],
        remote_port: params[12],
        metadata: params[13] ?? existing.metadata,
      };
      rowsByAttemptId.set(String(existing.attempt_id), updated);
      return [updated];
    }
    if (/UPDATE archimancy_http_effect_attempts\s+SET status = 'indeterminate'/iu.test(query)) {
      const existing = rowsByAttemptId.get(String(params[0]));
      if (!existing || existing.status !== 'pending') return [];
      const updated: Record<string, unknown> = {
        ...existing,
        status: 'indeterminate',
        completed_at: params[1],
        duration_ms: params[2],
        failure: params[3],
        response_status: params[4],
        response_status_text: params[5],
        response_headers: params[6],
        response_body: params[7],
        response_body_sha256: params[8],
        response_body_size_bytes: params[9],
        tls_peer: params[10],
        remote_address: params[11],
        remote_port: params[12],
        metadata: params[13] ?? existing.metadata,
      };
      rowsByAttemptId.set(String(existing.attempt_id), updated);
      return [updated];
    }
    throw new Error(`Unexpected SQL in fake harness: ${query}`);
  };

  const tx: ApplicationPostgresTransactionSql = {
    unsafe: execUnsafe,
    json: (value: unknown) => value,
  };
  const sql: ApplicationPostgresSql = {
    unsafe: execUnsafe,
    begin: async (callback) => {
      const rowsSnapshot = new Map(
        [...rowsByAttemptId.entries()].map(([key, row]) => [key, { ...row }]),
      );
      const companionSnapshot = new Map(companionRows);
      try {
        return await callback(tx);
      } catch (error) {
        rowsByAttemptId = rowsSnapshot;
        companionRows = companionSnapshot;
        throw error;
      }
    },
    json: (value: unknown) => value,
    end: async () => {},
  };

  return {
    sql,
    statements,
    get companionRows() {
      return companionRows;
    },
  };
}

describe('journalled external HTTP effect', () => {
  it('passes the neutral conformance suite on the deterministic journal store', async () => {
    const report = await runApplicationHttpEffectConformance(() => createDeterministicHttpEffectJournalStore());
    expect(report.passed).toEqual([
      'initial-attempt-bytes-tls-and-redaction',
      'idempotent-replay-without-reexecution',
      'request-digest-conflict-refusal',
      'failed-attempt-and-retry-distinct-attempt-id',
      'concurrent-in-flight-refusal',
    ]);
  });

  it('captures exact bytes, headers, retryable status attempts, redirects, limits, timeouts, and policy refusals over real loopback HTTP', async () => {
    let hits = 0;
    let flakyHits = 0;
    const rawBinary = new Uint8Array([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff, 0x42]);
    const port = await listen(createHttpServer((req, res) => {
      if (req.url === '/binary') {
        hits += 1;
        res.statusCode = 201;
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Set-Cookie', ['session=alpha', 'theme=dark']);
        res.setHeader('X-Multi', ['one', 'two']);
        res.end(Buffer.from(rawBinary));
        return;
      }
      if (req.url === '/flaky-503') {
        flakyHits += 1;
        if (flakyHits === 1) {
          res.statusCode = 503;
          res.setHeader('Retry-After', '1');
          res.end('temporary overload');
          return;
        }
        res.statusCode = 200;
        res.end('recovered');
        return;
      }
      if (req.url === '/redirect') {
        res.statusCode = 302;
        res.setHeader('Location', '/binary');
        res.end();
        return;
      }
      if (req.url === '/large') {
        res.statusCode = 200;
        res.end(Buffer.alloc(4096, 0x61));
        return;
      }
      if (req.url === '/slow') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.statusCode = 200;
            res.end('late');
          }
        }, 400);
        return;
      }
      res.statusCode = 404;
      res.end('not found');
    }));

    const store = createDeterministicHttpEffectJournalStore();
    const runtime = createJournalledHttpEffectRuntime({
      store,
      transport: createNodeHttpEffectTransport({ allowInsecureHttp: true, allowPrivateAddresses: true }),
    });

    const first = await runtime.execute({
      scope: 'loopback-http',
      idempotencyKey: 'bin-1',
      method: 'POST',
      url: `http://127.0.0.1:${port}/binary`,
      headers: { Authorization: 'Bearer top-secret', 'X-Api-Key': 'key-123', Accept: 'application/octet-stream' },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(first.replayed).toBe(false);
    expect(first.status).toBe(201);
    expect(Buffer.compare(Buffer.from(first.body), Buffer.from(rawBinary))).toBe(0);
    expect(first.bodySizeBytes).toBe(rawBinary.byteLength);
    expect(first.headers.filter(([name]) => name === 'set-cookie')).toEqual([
      ['set-cookie', 'session=alpha'],
      ['set-cookie', 'theme=dark'],
    ]);
    expect(first.remoteAddress).toBe('127.0.0.1');
    expect(first.remotePort).toBe(port);

    const persisted = await runtime.readAttempt(first.attemptId);
    expect(persisted?.requestHeaders).toContainEqual(['authorization', '[REDACTED]']);
    expect(persisted?.requestHeaders).toContainEqual(['x-api-key', '[REDACTED]']);

    const replayed = await runtime.execute({
      scope: 'loopback-http',
      idempotencyKey: 'bin-1',
      method: 'POST',
      url: `http://127.0.0.1:${port}/binary`,
      headers: { accept: 'application/octet-stream', authorization: 'Bearer top-secret', 'x-api-key': 'key-123' },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(replayed.replayed).toBe(true);
    expect(replayed.attemptId).toBe(first.attemptId);
    expect(hits).toBe(1);

    // Retryable 503 preserves response bytes in failed attempt 1, then succeeds with a new attemptId on attempt 2.
    await expect(runtime.execute({
      scope: 'loopback-http',
      idempotencyKey: 'flaky-503',
      method: 'GET',
      url: `http://127.0.0.1:${port}/flaky-503`,
      retryableStatuses: [503],
    })).rejects.toMatchObject({
      code: 'HTTP_EFFECT_RETRYABLE_STATUS',
      retryable: true,
      attemptNumber: 1,
    });
    const recovered = await runtime.execute({
      scope: 'loopback-http',
      idempotencyKey: 'flaky-503',
      method: 'GET',
      url: `http://127.0.0.1:${port}/flaky-503`,
      retryableStatuses: [503],
    });
    expect(recovered.status).toBe(200);
    expect(recovered.attemptNumber).toBe(2);
    expect(new TextDecoder().decode(recovered.body)).toBe('recovered');
    const flakyHistory = await runtime.listAttempts('loopback-http', 'flaky-503');
    expect(flakyHistory).toHaveLength(2);
    expect(flakyHistory[0]?.attemptId).not.toBe(flakyHistory[1]?.attemptId);
    expect(flakyHistory[0]?.status).toBe('failed');
    expect(flakyHistory[0]?.response?.status).toBe(503);
    expect(new TextDecoder().decode(flakyHistory[0]?.response?.body)).toBe('temporary overload');

    // Redirect policies.
    const manualRedirect = await runtime.execute({
      scope: 'loopback-http',
      idempotencyKey: 'redir-manual',
      method: 'GET',
      url: `http://127.0.0.1:${port}/redirect`,
      redirectPolicy: 'manual',
    });
    expect(manualRedirect.status).toBe(302);
    expect(manualRedirect.headers).toContainEqual(['location', '/binary']);

    await expect(runtime.execute({
      scope: 'loopback-http',
      idempotencyKey: 'redir-error',
      method: 'GET',
      url: `http://127.0.0.1:${port}/redirect`,
      redirectPolicy: 'error',
    })).rejects.toMatchObject({ code: 'HTTP_EFFECT_REDIRECT_REJECTED', retryable: false });

    // Maximum bytes enforcement.
    await expect(runtime.execute({
      scope: 'loopback-http',
      idempotencyKey: 'too-large',
      method: 'GET',
      url: `http://127.0.0.1:${port}/large`,
      maximumBytes: 512,
    })).rejects.toMatchObject({ code: 'HTTP_EFFECT_MAX_BYTES_EXCEEDED', retryable: false });

    // Timeout enforcement.
    await expect(runtime.execute({
      scope: 'loopback-http',
      idempotencyKey: 'slow-1',
      method: 'GET',
      url: `http://127.0.0.1:${port}/slow`,
      timeoutMs: 60,
    })).rejects.toMatchObject({ code: 'HTTP_EFFECT_TIMEOUT', retryable: true });

    // Strict default network policy refuses insecure HTTP and local hostnames.
    const strictRuntime = createJournalledHttpEffectRuntime({
      store: createDeterministicHttpEffectJournalStore(),
      transport: createNodeHttpEffectTransport(),
    });
    await expect(strictRuntime.execute({
      scope: 'strict',
      idempotencyKey: 'insecure-1',
      method: 'GET',
      url: `http://127.0.0.1:${port}/binary`,
    })).rejects.toMatchObject({ code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED', retryable: false });
    await expect(strictRuntime.execute({
      scope: 'strict',
      idempotencyKey: 'localhost-1',
      method: 'GET',
      url: 'https://localhost:443/resource',
    })).rejects.toMatchObject({ code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED', retryable: false });
  });

  it('captures real TLS peer certificate evidence over loopback HTTPS and preserves it across idempotent replay', async () => {
    const { key, cert, fingerprint256 } = createSelfSignedLocalhostCertificate();
    let tlsHits = 0;
    const port = await listen(createHttpsServer({ key, cert }, (_req, res) => {
      tlsHits += 1;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end('{"verified":true}');
    }));

    const store = createDeterministicHttpEffectJournalStore();
    const trustedRuntime = createJournalledHttpEffectRuntime({
      store,
      transport: createNodeHttpEffectTransport({
        allowPrivateAddresses: true,
        tls: { ca: cert, rejectUnauthorized: true },
      }),
    });

    const live = await trustedRuntime.execute({
      scope: 'loopback-https',
      idempotencyKey: 'tls-1',
      method: 'GET',
      url: `https://localhost:${port}/status`,
    });
    expect(live.replayed).toBe(false);
    expect(live.status).toBe(200);
    expect(live.tlsPeer).toBeDefined();
    expect(live.tlsPeer?.authorized).toBe(true);
    expect(live.tlsPeer?.protocol).toMatch(/^TLSv1\.[23]$/u);
    expect(live.tlsPeer?.cipher).toBeTruthy();
    expect(live.tlsPeer?.servername).toBe('localhost');
    expect(live.tlsPeer?.peerSubject).toContain('CN=localhost');
    expect(live.tlsPeer?.peerIssuer).toContain('CN=localhost');
    expect(live.tlsPeer?.peerFingerprint256).toBe(fingerprint256);
    expect(live.tlsPeer?.peerSerialNumber).toBeTruthy();
    expect(live.tlsPeer?.validFrom).toBeTruthy();
    expect(live.tlsPeer?.validTo).toBeTruthy();

    const replay = await trustedRuntime.execute({
      scope: 'loopback-https',
      idempotencyKey: 'tls-1',
      method: 'GET',
      url: `https://localhost:${port}/status`,
    });
    expect(replay.replayed).toBe(true);
    expect(replay.attemptId).toBe(live.attemptId);
    expect(replay.tlsPeer).toEqual(live.tlsPeer);
    expect(tlsHits).toBe(1);

    // When verification is relaxed on an untrusted self-signed peer, tlsPeer still records authorized=false and authorizationError.
    const unverifiedRuntime = createJournalledHttpEffectRuntime({
      store: createDeterministicHttpEffectJournalStore(),
      transport: createNodeHttpEffectTransport({
        allowPrivateAddresses: true,
        tls: { rejectUnauthorized: false },
      }),
    });
    const observed = await unverifiedRuntime.execute({
      scope: 'loopback-https',
      idempotencyKey: 'tls-untrusted',
      method: 'GET',
      url: `https://localhost:${port}/status`,
    });
    expect(observed.tlsPeer?.authorized).toBe(false);
    expect(observed.tlsPeer?.authorizationError).toBeTruthy();
    expect(observed.tlsPeer?.peerFingerprint256).toBe(fingerprint256);
  });

  it('refuses unmigrated PostgreSQL schema without issuing DDL and passes full conformance over framework-migrated SQL store', async () => {
    const missing = createFakePostgresSql({ tablePresent: false });
    const missingStore = createPostgresHttpEffectJournalStore({ sql: missing.sql });
    await expect(missingStore.prepare?.()).rejects.toThrow(/HTTP_EFFECT_SCHEMA_MISSING/u);
    expect(missing.statements.some((statement) => /\bCREATE\s+TABLE\b/iu.test(statement))).toBe(false);

    const present = createFakePostgresSql({ tablePresent: true });
    const report = await runApplicationHttpEffectConformance(() =>
      createPostgresHttpEffectJournalStore({ sql: present.sql }),
    );
    expect(report.passed).toHaveLength(5);
    expect(present.statements.some((statement) => /\bCREATE\s+TABLE\b/iu.test(statement))).toBe(false);
    expect(present.statements.some((statement) => /pg_advisory_xact_lock/iu.test(statement))).toBe(true);
  });

  it('computes deterministic canonical request digests independent of header ordering and volatile headers', () => {
    const a = applicationHttpEffectRequestDigest({
      method: 'POST',
      url: 'https://api.example.test/v1/items?a=1',
      headers: { 'X-B': '2', 'X-A': '1', 'X-Request-Id': 'req-1' },
      body: '{"x":1}',
    });
    const b = applicationHttpEffectRequestDigest({
      method: 'POST',
      url: 'https://api.example.test/v1/items?a=1',
      headers: { 'x-a': '1', 'x-b': '2', 'x-request-id': 'req-2' },
      body: new TextEncoder().encode('{"x":1}'),
    });
    const c = applicationHttpEffectRequestDigest({
      method: 'POST',
      url: 'https://api.example.test/v1/items?a=1',
      headers: { 'x-a': '1', 'x-b': '2' },
      body: '{"x":2}',
    });
    expect(a.requestDigest).toBe(b.requestDigest);
    expect(a.requestDigest).not.toBe(c.requestDigest);
    expect(ApplicationHttpEffectConflictError.name).toBe('ApplicationHttpEffectConflictError');
    expect(ApplicationHttpEffectTransportError.name).toBe('ApplicationHttpEffectTransportError');
  });

  it('runs pre-body validateResponseHeaders before buffering body bytes and records non-retryable rejections', async () => {
    let streamedChunks = 0;
    const port = await listen(createHttpServer((req, res) => {
      if (req.url === '/disallowed-content-type') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('X-Robots-Tag', 'noindex');
        res.flushHeaders();
        // Send a large body only after headers are flushed; header rejection must abort before reading it.
        const timer = setInterval(() => {
          streamedChunks += 1;
          if (res.destroyed || streamedChunks > 20) {
            clearInterval(timer);
            if (!res.destroyed) res.end();
            return;
          }
          res.write(Buffer.alloc(4_096, 0x78));
        }, 5);
        res.on('close', () => clearInterval(timer));
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end('{"ok":true}');
    }));

    const store = createDeterministicHttpEffectJournalStore();
    const observedHeaders: Array<readonly [string, string]> = [];
    const runtime = createJournalledHttpEffectRuntime({
      store,
      transport: createNodeHttpEffectTransport({
        allowInsecureHttp: true,
        allowPrivateAddresses: true,
        validateResponseHeaders: ({ headers }) => {
          observedHeaders.push(...headers);
          const robots = headers.find(([name]) => name === 'x-robots-tag')?.[1];
          if (robots === 'noindex') {
            throw new Error('Blocked by X-Robots-Tag: noindex.');
          }
        },
      }),
    });

    await expect(runtime.execute({
      scope: 'header-validation',
      idempotencyKey: 'reject-robots',
      method: 'GET',
      url: `http://127.0.0.1:${port}/disallowed-content-type`,
      maximumBytes: 1_024,
    })).rejects.toMatchObject({
      code: 'HTTP_EFFECT_RESPONSE_HEADERS_REJECTED',
      retryable: false,
    });
    expect(observedHeaders).toContainEqual(['x-robots-tag', 'noindex']);
    expect(streamedChunks).toBeLessThan(10);

    const attempts = await runtime.listAttempts('header-validation', 'reject-robots');
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.status).toBe('failed');
    expect(attempts[0]?.failure?.code).toBe('HTTP_EFFECT_RESPONSE_HEADERS_REJECTED');
    expect(attempts[0]?.failure?.retryable).toBe(false);

    // Per-request custom ApplicationHttpEffectTransportError preserves custom code and retryable flag.
    await expect(runtime.execute({
      scope: 'header-validation',
      idempotencyKey: 'custom-reject',
      method: 'GET',
      url: `http://127.0.0.1:${port}/ok`,
      validateResponseHeaders: ({ status }) => {
        if (status === 200) {
          throw new ApplicationHttpEffectTransportError({
            code: 'HTTP_EFFECT_CUSTOM_CONTENT_POLICY',
            message: 'Rejected by caller header policy.',
            retryable: false,
          });
        }
      },
    })).rejects.toMatchObject({
      code: 'HTTP_EFFECT_CUSTOM_CONTENT_POLICY',
      retryable: false,
    });
  });

  it('supports explicit pinnedAddress, resolveAddress, and deterministic clock while enforcing public-address policy', async () => {
    const { key, cert } = createSelfSignedLocalhostCertificate();
    let seenHostHeader: string | undefined;
    const port = await listen(createHttpsServer({ key, cert }, (req, res) => {
      seenHostHeader = req.headers.host;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end('{"pinned":true}');
    }));

    // Explicit private pinnedAddress MUST fail closed when allowPrivateAddresses is false.
    const strictTransport = createNodeHttpEffectTransport();
    await expect(strictTransport.execute({
      attemptId: 'att-strict-1',
      attemptNumber: 1,
      method: 'GET',
      url: `https://example.test:${port}/check`,
      headers: [],
      timeoutMs: 5_000,
      maximumBytes: 1_024,
      redirectPolicy: 'error',
      pinnedAddress: { address: '127.0.0.1', family: 4 },
    })).rejects.toMatchObject({
      code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
      retryable: false,
    });

    // Invalid pinnedAddress or mismatched family fails closed even when private addresses are allowed.
    const permissiveTransport = createNodeHttpEffectTransport({ allowPrivateAddresses: true });
    await expect(permissiveTransport.execute({
      attemptId: 'att-bad-ip',
      attemptNumber: 1,
      method: 'GET',
      url: `https://localhost:${port}/check`,
      headers: [],
      timeoutMs: 5_000,
      maximumBytes: 1_024,
      redirectPolicy: 'error',
      pinnedAddress: { address: 'not-an-ip' },
    })).rejects.toMatchObject({
      code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
      retryable: false,
    });
    await expect(permissiveTransport.execute({
      attemptId: 'att-bad-family',
      attemptNumber: 1,
      method: 'GET',
      url: `https://localhost:${port}/check`,
      headers: [],
      timeoutMs: 5_000,
      maximumBytes: 1_024,
      redirectPolicy: 'error',
      pinnedAddress: { address: '127.0.0.1', family: 6 },
    })).rejects.toMatchObject({
      code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
      retryable: false,
    });

    // Deterministic clock + explicit pinnedAddress connects directly to the pinned IP while preserving TLS SNI and Host.
    const ticks = [
      new Date('2026-11-30T10:00:00.000Z'),
      new Date('2026-11-30T10:00:00.050Z'),
      new Date('2026-11-30T10:00:00.125Z'),
    ];
    let tickIndex = 0;
    const deterministicClock = () => ticks[Math.min(tickIndex++, ticks.length - 1)]!;
    const pinnedTransport = createNodeHttpEffectTransport({
      allowPrivateAddresses: true,
      tls: { ca: cert, rejectUnauthorized: true },
      clock: deterministicClock,
    });
    const response = await pinnedTransport.execute({
      attemptId: 'att-pinned-1',
      attemptNumber: 1,
      method: 'GET',
      url: `https://localhost:${port}/check`,
      headers: [],
      timeoutMs: 5_000,
      maximumBytes: 4_096,
      redirectPolicy: 'error',
      pinnedAddress: { address: '127.0.0.1', family: 4 },
    });
    expect(response.status).toBe(200);
    expect(seenHostHeader).toBe(`localhost:${port}`);
    expect(response.remoteAddress).toBe('127.0.0.1');
    expect(response.startedAt).toBe('2026-11-30T10:00:00.000Z');
    expect(response.tlsPeer?.validatedAt).toBe('2026-11-30T10:00:00.050Z');
    expect(response.completedAt).toBe('2026-11-30T10:00:00.125Z');
    expect(response.durationMs).toBe(125);

    // Transport-level resolveAddress supplies a pinned address dynamically per hostname.
    let resolvedHost: string | undefined;
    const resolvedTransport = createNodeHttpEffectTransport({
      allowPrivateAddresses: true,
      tls: { ca: cert, rejectUnauthorized: true },
      resolveAddress: async (hostname) => {
        resolvedHost = hostname;
        return { address: '127.0.0.1', family: 4 };
      },
    });
    const resolvedResponse = await resolvedTransport.execute({
      attemptId: 'att-resolved-1',
      attemptNumber: 1,
      method: 'GET',
      url: `https://localhost:${port}/check`,
      headers: [],
      timeoutMs: 5_000,
      maximumBytes: 4_096,
      redirectPolicy: 'error',
    });
    expect(resolvedHost).toBe('localhost');
    expect(resolvedResponse.status).toBe(200);
    expect(resolvedResponse.remoteAddress).toBe('127.0.0.1');

    // resolveAddress returning a non-public IP MUST still fail closed when allowPrivateAddresses is false.
    const strictResolvedTransport = createNodeHttpEffectTransport({
      resolveAddress: async () => ({ address: '127.0.0.1', family: 4 }),
    });
    await expect(strictResolvedTransport.execute({
      attemptId: 'att-strict-resolved-1',
      attemptNumber: 1,
      method: 'GET',
      url: `https://example.test:${port}/check`,
      headers: [],
      timeoutMs: 5_000,
      maximumBytes: 1_024,
      redirectPolicy: 'error',
    })).rejects.toMatchObject({
      code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
      retryable: false,
    });

    // Under redirectPolicy: 'manual', validateResponseHeaders inspects 3xx Location headers before buffering body bytes.
    let redirectBodyChunks = 0;
    const redirectPort = await listen(createHttpServer((_req, res) => {
      res.statusCode = 302;
      res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
      res.flushHeaders();
      const timer = setInterval(() => {
        redirectBodyChunks += 1;
        if (res.destroyed || redirectBodyChunks > 20) {
          clearInterval(timer);
          if (!res.destroyed) res.end();
          return;
        }
        res.write(Buffer.alloc(4_096, 0x72));
      }, 5);
      res.on('close', () => clearInterval(timer));
    }));
    const redirectTransport = createNodeHttpEffectTransport({
      allowInsecureHttp: true,
      allowPrivateAddresses: true,
    });
    await expect(redirectTransport.execute({
      attemptId: 'att-redirect-header-check',
      attemptNumber: 1,
      method: 'GET',
      url: `http://127.0.0.1:${redirectPort}/redirect`,
      headers: [],
      timeoutMs: 5_000,
      maximumBytes: 1_024,
      redirectPolicy: 'manual',
      validateResponseHeaders: ({ status, headers }) => {
        if (status >= 300 && status < 400) {
          const location = headers.find(([name]) => name === 'location')?.[1] ?? '';
          if (location.includes('169.254.169.254')) {
            throw new Error('Blocked unsafe redirect Location header.');
          }
        }
      },
    })).rejects.toMatchObject({
      code: 'HTTP_EFFECT_RESPONSE_HEADERS_REJECTED',
      retryable: false,
    });
    expect(redirectBodyChunks).toBeLessThan(10);
  });

  it('extracts leafCertificateSpkiHash, non-root certificateChainHash, handshakeStartedAt, and honors tls.maxVersion', async () => {
    const chain = createSignedLocalhostCertificateChain();
    const chainPort = await listen(createHttpsServer({
      key: chain.leafKey,
      cert: `${chain.leafCert}\n${chain.intermediateCert}`,
    }, (_req, res) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end('{"chain":true}');
    }));

    const ticks = [
      new Date('2026-12-01T08:00:00.000Z'),
      new Date('2026-12-01T08:00:00.040Z'),
      new Date('2026-12-01T08:00:00.090Z'),
    ];
    let tickIndex = 0;
    const transport = createNodeHttpEffectTransport({
      allowPrivateAddresses: true,
      tls: {
        ca: chain.rootCert,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        maxVersion: 'TLSv1.2',
      },
      clock: () => ticks[Math.min(tickIndex++, ticks.length - 1)]!,
    });
    const response = await transport.execute({
      attemptId: 'att-chain-1',
      attemptNumber: 1,
      method: 'GET',
      url: `https://localhost:${chainPort}/chain`,
      headers: [],
      timeoutMs: 5_000,
      maximumBytes: 4_096,
      redirectPolicy: 'error',
    });

    expect(response.status).toBe(200);
    expect(response.tlsPeer?.authorized).toBe(true);
    expect(response.tlsPeer?.protocol).toBe('TLSv1.2');
    expect(response.tlsPeer?.leafCertificateSpkiHash).toBe(chain.expectedLeafSpkiHash);
    expect(response.tlsPeer?.leafCertificateSpkiHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(response.tlsPeer?.certificateChainHash).toBe(chain.expectedChainHash);
    expect(response.tlsPeer?.certificateChainHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(response.tlsPeer?.handshakeStartedAt).toBe('2026-12-01T08:00:00.000Z');
    expect(response.tlsPeer?.validatedAt).toBe('2026-12-01T08:00:00.040Z');

    // A self-signed leaf exposes leafCertificateSpkiHash and omits certificateChainHash (no non-root certs).
    const selfSigned = createSelfSignedLocalhostCertificate();
    const expectedSelfSpki = createHash('sha256')
      .update(new X509Certificate(selfSigned.cert).publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex');
    const selfPort = await listen(createHttpsServer({ key: selfSigned.key, cert: selfSigned.cert }, (_req, res) => {
      res.statusCode = 200;
      res.end('ok');
    }));
    const selfTransport = createNodeHttpEffectTransport({
      allowPrivateAddresses: true,
      tls: { ca: selfSigned.cert, rejectUnauthorized: true },
    });
    const selfResponse = await selfTransport.execute({
      attemptId: 'att-self-1',
      attemptNumber: 1,
      method: 'GET',
      url: `https://localhost:${selfPort}/self`,
      headers: [],
      timeoutMs: 5_000,
      maximumBytes: 1_024,
      redirectPolicy: 'error',
    });
    expect(selfResponse.tlsPeer?.leafCertificateSpkiHash).toBe(expectedSelfSpki);
    expect(selfResponse.tlsPeer?.certificateChainHash).toBeUndefined();
    expect(selfResponse.tlsPeer?.handshakeStartedAt).toBeTruthy();
  });

  it('persists indeterminate terminal attempts distinct from retryable failures and resolves them explicitly', async () => {
    const deterministicStore = createDeterministicHttpEffectJournalStore();
    let calls = 0;
    const runtime = createJournalledHttpEffectRuntime({
      store: deterministicStore,
      transport: {
        execute: async () => {
          calls += 1;
          throw new ApplicationHttpEffectTransportError({
            code: 'HTTP_EFFECT_TIMEOUT',
            message: 'Socket timed out after request bytes were flushed',
            retryable: false,
            indeterminate: true,
          });
        },
      },
    });

    await expect(
      runtime.execute({
        scope: 'settlement.dispatch',
        idempotencyKey: 'order-99',
        method: 'POST',
        url: 'https://partner.example.test/orders',
        body: new TextEncoder().encode('{"amount":100}'),
      }),
    ).rejects.toThrow('Socket timed out');
    expect(calls).toBe(1);

    const history = await deterministicStore.listAttempts('settlement.dispatch', 'order-99');
    expect(history).toHaveLength(1);
    const firstAttempt = history[0];
    if (!firstAttempt) throw new Error('expected recorded attempt');
    expect(firstAttempt.status).toBe('indeterminate');
    const indeterminateAttemptId = firstAttempt.attemptId;

    // A second execution refuses blind retry with HTTP_EFFECT_ATTEMPT_INDETERMINATE.
    await expect(
      runtime.execute({
        scope: 'settlement.dispatch',
        idempotencyKey: 'order-99',
        method: 'POST',
        url: 'https://partner.example.test/orders',
        body: new TextEncoder().encode('{"amount":100}'),
      }),
    ).rejects.toMatchObject({
      name: 'ApplicationHttpEffectConflictError',
      code: 'HTTP_EFFECT_ATTEMPT_INDETERMINATE',
      existingAttemptId: indeterminateAttemptId,
    });
    expect(calls).toBe(1);

    // Explicit reconciliation resolves indeterminate -> completed, enabling idempotent replay.
    if (!deterministicStore.resolveIndeterminateAttempt) {
      throw new Error('expected deterministic store to support resolveIndeterminateAttempt');
    }
    const settledBody = new TextEncoder().encode('{"settled":true}');
    const resolved = await deterministicStore.resolveIndeterminateAttempt(indeterminateAttemptId, {
      outcome: 'completed',
      completedAt: '2026-12-01T10:05:00.000Z',
      durationMs: 500,
      response: {
        status: 200,
        statusText: 'OK',
        headers: [['content-type', 'application/json']],
        body: settledBody,
        bodySha256: createHash('sha256').update(settledBody).digest('hex'),
        bodySizeBytes: settledBody.byteLength,
        startedAt: '2026-12-01T10:04:59.500Z',
        completedAt: '2026-12-01T10:05:00.000Z',
        durationMs: 500,
      },
      metadata: { reconciledBy: 'operator-audit' },
    });
    expect(resolved.status).toBe('completed');
    expect(resolved.metadata).toEqual({ reconciledBy: 'operator-audit' });

    const replay = await runtime.execute({
      scope: 'settlement.dispatch',
      idempotencyKey: 'order-99',
      method: 'POST',
      url: 'https://partner.example.test/orders',
      body: new TextEncoder().encode('{"amount":100}'),
    });
    expect(replay.replayed).toBe(true);
    expect(replay.status).toBe(200);
    expect(calls).toBe(1);

    // Verify classifyIndeterminate callback and indeterminate -> failed reconciliation enabling retry.
    const fake = createFakePostgresSql({ tablePresent: true });
    const pgStore = createPostgresHttpEffectJournalStore({ sql: fake.sql });
    let pgCalls = 0;
    const pgRuntime = createJournalledHttpEffectRuntime({
      store: pgStore,
      transport: {
        execute: async () => {
          pgCalls += 1;
          if (pgCalls === 1) {
            throw new ApplicationHttpEffectTransportError({
              code: 'HTTP_EFFECT_TRANSPORT_FAILED',
              message: 'Connection reset mid-response',
              retryable: true,
            });
          }
          const okBody = new TextEncoder().encode('{"ok":true}');
          return {
            status: 201,
            statusText: 'Created',
            headers: [['content-type', 'application/json']],
            body: okBody,
            bodySha256: createHash('sha256').update(okBody).digest('hex'),
            bodySizeBytes: okBody.byteLength,
            startedAt: '2026-12-01T10:10:00.000Z',
            completedAt: '2026-12-01T10:10:00.050Z',
            durationMs: 50,
          };
        },
      },
    });

    await expect(
      pgRuntime.execute({
        scope: 'settlement.dispatch',
        idempotencyKey: 'order-100',
        method: 'POST',
        url: 'https://partner.example.test/orders',
        classifyIndeterminate: (error) => error.code === 'HTTP_EFFECT_TRANSPORT_FAILED',
      }),
    ).rejects.toThrow('Connection reset');

    const pgHistory = await pgStore.listAttempts('settlement.dispatch', 'order-100');
    const pgFirst = pgHistory[0];
    if (!pgFirst) throw new Error('expected recorded postgres attempt');
    expect(pgFirst.status).toBe('indeterminate');
    expect(fake.statements.some((s) => /status = 'indeterminate'/iu.test(s))).toBe(true);

    await expect(
      pgRuntime.execute({
        scope: 'settlement.dispatch',
        idempotencyKey: 'order-100',
        method: 'POST',
        url: 'https://partner.example.test/orders',
      }),
    ).rejects.toBeInstanceOf(ApplicationHttpEffectConflictError);

    // Reconcile indeterminate -> failed inside a transaction alongside a companion audit record.
    const failedOutcome = await pgStore.resolveIndeterminateAttemptInTransaction(
      pgFirst.attemptId,
      {
        outcome: 'failed',
        completedAt: '2026-12-01T10:10:01.000Z',
        durationMs: 1_000,
        failure: { code: 'CONFIRMED_NOT_APPLIED', message: 'Upstream confirmed absent', retryable: true },
      },
      async ({ sql, attempt }) => {
        expect(attempt.status).toBe('failed');
        await sql.unsafe('INSERT INTO companion_records (id, value) VALUES ($1, $2)', ['audit-100', 'confirmed-absent']);
      },
    );
    expect(failedOutcome.attempt.status).toBe('failed');
    expect(fake.companionRows.get('audit-100')).toBe('confirmed-absent');

    // Now retry succeeds as attempt #2.
    const retried = await pgRuntime.execute({
      scope: 'settlement.dispatch',
      idempotencyKey: 'order-100',
      method: 'POST',
      url: 'https://partner.example.test/orders',
    });
    expect(retried.replayed).toBe(false);
    expect(retried.attemptNumber).toBe(2);
    expect(retried.status).toBe(201);
  });

  it('commits or rolls back companion domain writes atomically under FOR UPDATE row lock and journals companion operations', async () => {
    const fake = createFakePostgresSql({ tablePresent: true });
    const store = createPostgresHttpEffectJournalStore({ sql: fake.sql });

    const reqBody = new TextEncoder().encode('{"seq":1}');
    const digest = applicationHttpEffectRequestDigest({
      method: 'POST',
      url: 'https://partner.example.test/commit',
      body: reqBody,
    });
    const begun = await store.beginAttempt({
      attemptId: 'att-tx-1',
      scope: 'billing.sync',
      idempotencyKey: 'sync-1',
      requestDigest: digest.requestDigest,
      method: 'POST',
      url: 'https://partner.example.test/commit',
      requestHeaders: [],
      requestBodySha256: digest.bodySha256,
      requestBodySizeBytes: reqBody.byteLength,
      startedAt: '2026-12-01T11:00:00.000Z',
    });
    expect(begun.kind).toBe('attempt');
    if (begun.kind !== 'attempt') throw new Error('expected attempt');

    const doneBody = new TextEncoder().encode('{"done":true}');
    const doneResponse = {
      status: 200,
      statusText: 'OK',
      headers: [] as const,
      body: doneBody,
      bodySha256: createHash('sha256').update(doneBody).digest('hex'),
      bodySizeBytes: doneBody.byteLength,
      startedAt: '2026-12-01T11:00:00.000Z',
      completedAt: '2026-12-01T11:00:00.100Z',
      durationMs: 100,
    };

    // When the transactional guard throws, BOTH the companion write AND the attempt status roll back.
    await expect(
      store.completeAttemptInTransaction(
        begun.record.attemptId,
        {
          completedAt: '2026-12-01T11:00:00.100Z',
          durationMs: 100,
          response: doneResponse,
        },
        async ({ sql, attempt }) => {
          expect(attempt.attemptId).toBe(begun.record.attemptId);
          expect(attempt.status).toBe('completed');
          await sql.unsafe('INSERT INTO companion_records (id, value) VALUES ($1, $2)', ['tx-1', 'uncommitted']);
          throw new Error('domain invariant violation');
        },
      ),
    ).rejects.toThrow('domain invariant violation');

    expect(fake.companionRows.has('tx-1')).toBe(false);
    expect((await store.readAttempt(begun.record.attemptId))?.status).toBe('pending');
    expect(fake.statements.some((s) => /FOR UPDATE/iu.test(s))).toBe(true);

    // Succeeding guard commits both the attempt completion and the companion write atomically.
    const completed = await store.completeAttemptInTransaction(
      begun.record.attemptId,
      {
        completedAt: '2026-12-01T11:00:00.200Z',
        durationMs: 200,
        response: doneResponse,
        metadata: { ledgerSeq: 1 },
      },
      async ({ sql }) => {
        await sql.unsafe('INSERT INTO companion_records (id, value) VALUES ($1, $2)', ['tx-1', 'committed']);
        return 'saved';
      },
    );
    expect(completed.attempt.status).toBe('completed');
    expect(completed.attempt.metadata).toEqual({ ledgerSeq: 1 });
    expect(completed.result).toBe('saved');
    expect(fake.companionRows.get('tx-1')).toBe('committed');

    // Non-HTTP companion operation rows share the same idempotency ledger.
    const opPayload = new TextEncoder().encode('{"receipt":"op-42"}');
    const opStarted = await store.beginOperation({
      attemptId: 'op-att-42',
      scope: 'ledger.finalize',
      operation: 'apply-checkpoint',
      idempotencyKey: 'checkpoint-42',
      requestDigest: createHash('sha256').update('checkpoint-42').digest('hex'),
      startedAt: '2026-12-01T11:01:00.000Z',
      metadata: { batch: 42 },
    });
    expect(opStarted.kind).toBe('attempt');
    if (opStarted.kind !== 'attempt') throw new Error('expected attempt');
    expect(opStarted.record.method).toBe('OPERATION');
    expect(opStarted.record.url).toBe('operation://apply-checkpoint');

    const opCompleted = await store.completeOperationInTransaction(
      opStarted.record.attemptId,
      {
        completedAt: '2026-12-01T11:01:00.050Z',
        durationMs: 50,
        output: opPayload,
        metadata: { batch: 42, finalized: true },
      },
      async ({ sql }) => {
        await sql.unsafe('INSERT INTO companion_records (id, value) VALUES ($1, $2)', ['checkpoint-42', 'applied']);
      },
    );
    expect(opCompleted.attempt.status).toBe('completed');
    expect(new TextDecoder().decode(opCompleted.attempt.output)).toBe('{"receipt":"op-42"}');
    expect(opCompleted.attempt.outputSizeBytes).toBe(opPayload.byteLength);
    expect(fake.companionRows.get('checkpoint-42')).toBe('applied');

    // Replay returns the stored operation row with output intact.
    const opReplay = await store.beginOperation({
      attemptId: 'op-att-42-replay',
      scope: 'ledger.finalize',
      operation: 'apply-checkpoint',
      idempotencyKey: 'checkpoint-42',
      requestDigest: createHash('sha256').update('checkpoint-42').digest('hex'),
      startedAt: '2026-12-01T11:02:00.000Z',
    });
    expect(opReplay.kind).toBe('replay');
    if (opReplay.kind === 'replay') {
      expect(new TextDecoder().decode(opReplay.record.output)).toBe('{"receipt":"op-42"}');
    }

    // Mismatched requestDigest refuses with HTTP_EFFECT_REQUEST_DIGEST_CONFLICT.
    await expect(
      store.beginOperation({
        attemptId: 'op-att-42-conflict',
        scope: 'ledger.finalize',
        operation: 'apply-checkpoint',
        idempotencyKey: 'checkpoint-42',
        requestDigest: createHash('sha256').update('different-payload').digest('hex'),
        startedAt: '2026-12-01T11:02:01.000Z',
      }),
    ).rejects.toMatchObject({ code: 'HTTP_EFFECT_REQUEST_DIGEST_CONFLICT' });
  });

  it('executeOperationInTransaction commits or rolls back journal and companion rows atomically in one transaction', async () => {
    const fake = createFakePostgresSql({ tablePresent: true });
    const store = createPostgresHttpEffectJournalStore({ sql: fake.sql });
    const digest = createHash('sha256').update('atomic-op-1').digest('hex');

    // 1. Throwing inside effect rolls back BOTH the companion row AND the pending journal row (zero stranded rows).
    await expect(
      store.executeOperationInTransaction(
        {
          attemptId: 'atomic-att-1-fail',
          scope: 'companion.atomic',
          operation: 'apply-entry',
          idempotencyKey: 'entry-1',
          requestDigest: digest,
          startedAt: '2026-12-01T12:00:00.000Z',
          metadata: { source: 'test' },
        },
        async ({ sql, attempt }) => {
          expect(attempt.status).toBe('pending');
          expect(attempt.method).toBe('OPERATION');
          await sql.unsafe('INSERT INTO companion_records (id, value) VALUES ($1, $2)', ['entry-1', 'rolled-back']);
          throw new Error('route.not_found');
        },
      ),
    ).rejects.toThrow('route.not_found');

    expect(fake.companionRows.has('entry-1')).toBe(false);
    expect(await store.listAttempts('companion.atomic', 'entry-1')).toEqual([]);
    expect(await store.readAttempt('atomic-att-1-fail')).toBeUndefined();

    // 2. Subsequent call succeeds cleanly in one transaction, committing journal + companion rows together.
    let invocations = 0;
    const completed = await store.executeOperationInTransaction<{ readonly id: string; readonly applied: boolean }>(
      {
        attemptId: 'atomic-att-1-ok',
        scope: 'companion.atomic',
        operation: 'apply-entry',
        idempotencyKey: 'entry-1',
        requestDigest: digest,
        startedAt: '2026-12-01T12:00:01.000Z',
        completedAt: '2026-12-01T12:00:01.045Z',
        metadata: { source: 'test' },
        output: (result) => JSON.stringify(result),
        completionMetadata: (result) => ({ committedId: result.id }),
      },
      async ({ sql }) => {
        invocations += 1;
        await sql.unsafe('INSERT INTO companion_records (id, value) VALUES ($1, $2)', ['entry-1', 'committed']);
        return { id: 'entry-1', applied: true };
      },
    );

    expect(completed.kind).toBe('completed');
    if (completed.kind !== 'completed') throw new Error('expected completed outcome');
    expect(completed.result).toEqual({ id: 'entry-1', applied: true });
    expect(completed.attempt.status).toBe('completed');
    expect(completed.attempt.durationMs).toBe(45);
    expect(new TextDecoder().decode(completed.attempt.output)).toBe('{"id":"entry-1","applied":true}');
    expect(completed.attempt.metadata).toMatchObject({
      kind: 'companion-operation',
      operation: 'apply-entry',
      source: 'test',
      committedId: 'entry-1',
    });
    expect(fake.companionRows.get('entry-1')).toBe('committed');

    // 3. Replaying the same (scope, idempotencyKey, requestDigest) returns replay without re-running effect.
    const replayed = await store.executeOperationInTransaction(
      {
        attemptId: 'atomic-att-1-replay',
        scope: 'companion.atomic',
        operation: 'apply-entry',
        idempotencyKey: 'entry-1',
        requestDigest: digest,
        startedAt: '2026-12-01T12:00:02.000Z',
      },
      async () => {
        invocations += 1;
        return { id: 'entry-1', applied: false };
      },
    );
    expect(replayed.kind).toBe('replay');
    expect(replayed.attempt.attemptId).toBe('atomic-att-1-ok');
    expect(invocations).toBe(1);

    // 4. Conflicting requestDigest fails closed with HTTP_EFFECT_REQUEST_DIGEST_CONFLICT.
    await expect(
      store.executeOperationInTransaction(
        {
          attemptId: 'atomic-att-1-conflict',
          scope: 'companion.atomic',
          operation: 'apply-entry',
          idempotencyKey: 'entry-1',
          requestDigest: createHash('sha256').update('different-atomic-op').digest('hex'),
          startedAt: '2026-12-01T12:00:03.000Z',
        },
        async () => ({ id: 'entry-1', applied: false }),
      ),
    ).rejects.toMatchObject({ code: 'HTTP_EFFECT_REQUEST_DIGEST_CONFLICT' });
    expect(invocations).toBe(1);

    // 5. Existing pending or indeterminate attempts refuse with explicit conflict codes.
    await store.beginOperation({
      attemptId: 'atomic-att-pending',
      scope: 'companion.atomic',
      operation: 'apply-entry',
      idempotencyKey: 'entry-pending',
      requestDigest: digest,
      startedAt: '2026-12-01T12:01:00.000Z',
    });
    await expect(
      store.executeOperationInTransaction(
        {
          attemptId: 'atomic-att-pending-2',
          scope: 'companion.atomic',
          operation: 'apply-entry',
          idempotencyKey: 'entry-pending',
          requestDigest: digest,
          startedAt: '2026-12-01T12:01:01.000Z',
        },
        async () => {},
      ),
    ).rejects.toMatchObject({ code: 'HTTP_EFFECT_ATTEMPT_IN_PROGRESS' });

    await store.markAttemptIndeterminate('atomic-att-pending', {
      completedAt: '2026-12-01T12:01:02.000Z',
      durationMs: 2_000,
      failure: {
        code: 'HTTP_EFFECT_TRANSPORT_FAILED',
        message: 'connection dropped',
        retryable: true,
      },
    });
    await expect(
      store.executeOperationInTransaction(
        {
          attemptId: 'atomic-att-indeterminate-2',
          scope: 'companion.atomic',
          operation: 'apply-entry',
          idempotencyKey: 'entry-pending',
          requestDigest: digest,
          startedAt: '2026-12-01T12:01:03.000Z',
        },
        async () => {},
      ),
    ).rejects.toMatchObject({ code: 'HTTP_EFFECT_ATTEMPT_INDETERMINATE' });
  });
});
