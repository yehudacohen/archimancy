import { Socket } from 'node:net';

const maxMultiHostEntries = 16;

export interface ParsedApplicationPostgresTcpConnection {
  readonly hosts: readonly string[];
  readonly ports: readonly number[];
  readonly user: string;
  readonly database: string;
  readonly password: () => string;
}

function invalidTcpUrlError(): Error {
  return new Error('PostgreSQL query runtime requires an explicit TCP connection URL.');
}

function parseAuthoritySegment(segment: string): { readonly host: string; readonly port: number } {
  if (!segment) throw invalidTcpUrlError();
  const parsed = new URL(`postgresql://placeholder@${segment}/database`);
  if (
    parsed.username !== 'placeholder'
    || parsed.password !== ''
    || parsed.pathname !== '/database'
    || parsed.search !== ''
    || parsed.hash !== ''
  ) {
    throw invalidTcpUrlError();
  }
  const host = decodeURIComponent(parsed.hostname).replace(/^\[|\]$/gu, '');
  if (!host || /[/\\,\0\r\n\s]/u.test(host)) throw invalidTcpUrlError();
  // Reject explicit empty port (`host:`) as well as out-of-range ports.
  const withoutIpv6 = segment.startsWith('[') ? segment.slice(segment.indexOf(']') + 1) : segment;
  if (withoutIpv6.includes(':')) {
    const rawPort = withoutIpv6.slice(withoutIpv6.indexOf(':') + 1);
    if (!/^\d+$/u.test(rawPort)) throw invalidTcpUrlError();
  }
  const port = parsed.port ? Number(parsed.port) : 5432; // PostgreSQL's protocol port, not an inferred provider binding.
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalidTcpUrlError();
  return { host, port };
}

function splitPostgresUrl(url: string): {
  readonly protocol: string;
  readonly userinfo: string;
  readonly hostList: string;
  readonly rest: string;
} | undefined {
  const schemeEnd = url.indexOf('://');
  if (schemeEnd < 0) return undefined;
  const protocol = url.slice(0, schemeEnd + 1).toLowerCase();
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') return undefined;
  const afterScheme = url.slice(schemeEnd + 3);
  const boundary = afterScheme.search(/[/?#]/u);
  const authority = boundary === -1 ? afterScheme : afterScheme.slice(0, boundary);
  const rest = boundary === -1 ? '' : afterScheme.slice(boundary);
  const atIndex = authority.lastIndexOf('@');
  if (atIndex === -1) {
    return { protocol, userinfo: '', hostList: authority, rest };
  }
  return { protocol, userinfo: authority.slice(0, atIndex), hostList: authority.slice(atIndex + 1), rest };
}

/**
 * Strictly parse a single-host or bounded multi-host libpq PostgreSQL TCP URL.
 * Rejects socket paths, empty host segments, trailing commas, control bytes,
 * missing credentials/database, and out-of-range ports.
 */
export function parseApplicationPostgresTcpConnection(url: string): ParsedApplicationPostgresTcpConnection {
  if (typeof url !== 'string' || !url.trim()) {
    throw new Error('PostgreSQL query runtime requires an explicit connection URL.');
  }
  try {
    const parts = splitPostgresUrl(url);
    if (!parts?.userinfo || !parts.hostList) throw invalidTcpUrlError();
    const segments = parts.hostList.split(',');
    if (segments.length === 0 || segments.length > maxMultiHostEntries) throw invalidTcpUrlError();
    const entries = segments.map(parseAuthoritySegment);
    const parsed = new URL(`${parts.protocol}//${parts.userinfo}@${segments[0]}${parts.rest}`);
    if (
      !['postgres:', 'postgresql:'].includes(parsed.protocol)
      || !parsed.username
      || parsed.pathname.length <= 1
    ) {
      throw invalidTcpUrlError();
    }
    const database = parsed.pathname.slice(1);
    if (/[\0\r\n]/u.test(database)) throw invalidTcpUrlError();
    const password = decodeURIComponent(parsed.password);
    return {
      hosts: entries.map((entry) => entry.host),
      ports: entries.map((entry) => entry.port),
      user: decodeURIComponent(parsed.username),
      database,
      password: () => password,
    };
  } catch {
    throw invalidTcpUrlError();
  }
}

/**
 * Inspect a URL for a valid libpq multi-host list without rejecting non-TCP or
 * unix-socket URLs used outside the closed query runtime.
 */
export function tryParseApplicationPostgresMultiHost(
  url: string,
): { readonly hosts: readonly string[]; readonly ports: readonly number[] } | undefined {
  if (typeof url !== 'string' || !url.includes(',')) return undefined;
  const parts = splitPostgresUrl(url);
  if (!parts?.hostList.includes(',')) return undefined;
  const segments = parts.hostList.split(',');
  if (segments.length < 2 || segments.length > maxMultiHostEntries) return undefined;
  try {
    const entries = segments.map(parseAuthoritySegment);
    return {
      hosts: entries.map((entry) => entry.host),
      ports: entries.map((entry) => entry.port),
    };
  } catch {
    return undefined;
  }
}

function connectSingleHost(host: string, port: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    let settled = false;
    const finish = (outcome: { readonly ok: true } | { readonly ok: false; readonly error: Error }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('connect', onConnect);
      socket.removeListener('error', onError);
      if (outcome.ok) {
        // Attach the connected target host/port so postgres.js sets exact TLS SNI servername.
        Object.assign(socket, { host, port });
        resolve(socket);
      } else {
        socket.destroy();
        reject(outcome.error);
      }
    };
    const onConnect = () => finish({ ok: true });
    const onError = (error: Error) => finish({ ok: false, error });
    const timer = setTimeout(() => {
      finish({ ok: false, error: Object.assign(new Error(`CONNECT_TIMEOUT ${host}:${port}`), { code: 'CONNECT_TIMEOUT' }) });
    }, timeoutMs);
    socket.once('connect', onConnect);
    socket.once('error', onError);
    socket.connect(port, host);
  });
}

/**
 * Create a postgres.js `options.socket` factory that tries hosts strictly in order
 * (e.g. `[-ro, -r]`) inside a single driver connection attempt.
 *
 * This avoids two defects in postgres.js's built-in multi-host loop:
 * 1. `retries` is never incremented on connect error, so when all hosts return
 *    ECONNREFUSED, `connectTimer.cancel()` resets the timeout on every attempt
 *    and spins forever.
 * 2. On `max > 1`, failing over through `closed()` increments `options.shared.retries`
 *    globally across the pool and stalls failover behind escalating backoff delays.
 */
export function createApplicationPostgresMultiHostSocket(options: {
  readonly hosts: readonly string[];
  readonly ports: readonly number[];
  readonly connectTimeoutSeconds?: number | undefined;
}): () => Promise<Socket> {
  const { hosts, ports } = options;
  const totalBudgetMs = Math.max(1_000, Math.round((options.connectTimeoutSeconds ?? 10) * 1_000));
  return async () => {
    const deadline = Date.now() + totalBudgetMs;
    let lastError: Error | undefined;
    for (let index = 0; index < hosts.length; index += 1) {
      const host = hosts[index];
      const port = ports[index];
      if (host === undefined || port === undefined) continue;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        lastError ??= Object.assign(new Error('CONNECT_TIMEOUT'), { code: 'CONNECT_TIMEOUT' });
        break;
      }
      const hostsLeft = hosts.length - index;
      const attemptTimeoutMs = Math.max(1, Math.min(remainingMs, Math.floor(remainingMs / hostsLeft)));
      try {
        return await connectSingleHost(host, port, attemptTimeoutMs);
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }
    // Return a socket whose error fires after postgres.js attaches its listeners so
    // `initial` rejects immediately and `onclose` returns the pool slot to `closed`
    // (throwing from `options.socket` would strand the connection in `connecting`).
    const failed = new Socket();
    Object.assign(failed, { host: hosts[0], port: ports[0] });
    const failure = lastError ?? Object.assign(new Error('CONNECT_TIMEOUT'), { code: 'CONNECT_TIMEOUT' });
    queueMicrotask(() => {
      failed.destroy(failure);
    });
    return failed;
  };
}
