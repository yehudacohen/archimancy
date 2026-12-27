import { describe, expect, it, vi } from 'vitest';
import {
  isTransientPostgresConnectionError,
  retryTransientPostgresStartup,
} from '../src/sql.js';

describe('isTransientPostgresConnectionError', () => {
  it.each([
    ['PgBouncer 08P01 cached login retry', Object.assign(new Error('server login has been failing, cached error: connect failed (server_login_retry)'), { code: '08P01' })],
    ['PgBouncer 08P01 connect failed', Object.assign(new Error('connect failed'), { code: '08P01' })],
    ['PgBouncer 08P01 server conn crashed', Object.assign(new Error('server conn crashed?'), { code: '08P01' })],
    ['PgBouncer 08P01 cannot connect to server', Object.assign(new Error('pgbouncer cannot connect to server'), { code: '08P01' })],
    ['PgBouncer 08P01 server_connect_timeout', Object.assign(new Error('server_connect_timeout'), { code: '08P01' })],
    ['PgBouncer 08P01 database system is starting up', Object.assign(new Error('database system is starting up'), { code: '08P01' })],
    ['class 08000', Object.assign(new Error('connection exception'), { code: '08000' })],
    ['class 08001', Object.assign(new Error('sqlclient unable to establish sqlconnection'), { code: '08001' })],
    ['class 08003', Object.assign(new Error('connection does not exist'), { code: '08003' })],
    ['class 08004', Object.assign(new Error('sqlserver rejected establishment'), { code: '08004' })],
    ['class 08006', Object.assign(new Error('connection failure'), { code: '08006' })],
    ['class 08007', Object.assign(new Error('transaction resolution unknown'), { code: '08007' })],
    ['57P01 admin_shutdown', Object.assign(new Error('terminating connection'), { code: '57P01' })],
    ['57P02 crash_shutdown', Object.assign(new Error('crash shutdown'), { code: '57P02' })],
    ['57P03 cannot_connect_now', Object.assign(new Error('the database system is starting up'), { code: '57P03' })],
    ['sqlState field 08P01 with transient message', { sqlState: '08P01', message: 'server_login_retry' }],
    ['ECONNREFUSED', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
    ['ECONNRESET', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })],
    ['ETIMEDOUT', Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' })],
    ['EPIPE', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })],
    ['CONNECTION_CLOSED', Object.assign(new Error('connection closed'), { code: 'CONNECTION_CLOSED' })],
    ['CONNECTION_ENDED', Object.assign(new Error('connection ended'), { code: 'CONNECTION_ENDED' })],
    ['CONNECT_TIMEOUT', Object.assign(new Error('connect timeout'), { code: 'CONNECT_TIMEOUT' })],
    ['message-only server_login_retry', new Error('cached error: connect failed (server_login_retry)')],
    ['message-only server login has been failing', new Error('server login has been failing')],
  ])('classifies %s as transient', (_label, error) => {
    expect(isTransientPostgresConnectionError(error)).toBe(true);
  });

  it('walks nested .cause chains up to depth 6 and tolerates cycles', () => {
    let nested: Error = Object.assign(new Error('connect failed (server_login_retry)'), { code: '08P01' });
    for (let i = 0; i < 6; i += 1) {
      nested = new Error(`wrapper-${i}`, { cause: nested });
    }
    expect(isTransientPostgresConnectionError(nested)).toBe(true);

    const tooDeep = new Error('wrapper-too-deep', { cause: nested });
    expect(isTransientPostgresConnectionError(tooDeep)).toBe(false);

    const cyclic: { code?: string; cause?: unknown } = { code: '42P01' };
    cyclic.cause = cyclic;
    expect(isTransientPostgresConnectionError(cyclic)).toBe(false);
  });

  it('reads prototype getters safely while not invoking hostile own accessors', () => {
    const protoError = Object.create({
      get code() { return '08006'; },
      get message() { return 'connection failure'; },
    });
    expect(isTransientPostgresConnectionError(protoError)).toBe(true);

    let reads = 0;
    const hostile = new Error('plain');
    for (const key of ['code', 'sqlState', 'message', 'cause']) {
      Object.defineProperty(hostile, key, {
        get() {
          reads += 1;
          return '08006';
        },
        configurable: true,
      });
    }
    expect(isTransientPostgresConnectionError(hostile)).toBe(false);
    expect(reads).toBe(0);
  });

  it.each([
    ['08P01 bind parameter mismatch', Object.assign(new Error('bind message supplies 2 parameters, but prepared statement requires 3'), { code: '08P01' })],
    ['08P01 unsupported startup parameter', Object.assign(new Error('unsupported startup parameter'), { code: '08P01' })],
    ['28P01 invalid password', Object.assign(new Error('password authentication failed'), { code: '28P01' })],
    ['3D000 invalid database', Object.assign(new Error('database does not exist'), { code: '3D000' })],
    ['42P01 undefined table', Object.assign(new Error('relation does not exist'), { code: '42P01' })],
    ['42601 syntax error', Object.assign(new Error('syntax error'), { code: '42601' })],
    ['23505 unique violation', Object.assign(new Error('duplicate key'), { code: '23505' })],
    ['plain config error', new Error('DATABASE_URL is missing')],
    ['null', null],
    ['string', '08P01'],
  ])('classifies %s as permanent', (_label, error) => {
    expect(isTransientPostgresConnectionError(error)).toBe(false);
  });
});

describe('retryTransientPostgresStartup', () => {
  it('retries PgBouncer 08P01 server_login_retry failures deterministically and logs without leaking credentials', async () => {
    let nowMs = 0;
    const sleeps: number[] = [];
    const logged: string[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation((message) => {
      logged.push(String(message));
    });
    try {
      let attempts = 0;
      const result = await retryTransientPostgresStartup(
        async () => {
          attempts += 1;
          if (attempts <= 3) {
            throw Object.assign(
              new Error('postgresql://secret-user:secret-pass@db.internal/app server login has been failing (server_login_retry)'),
              { code: '08P01' },
            );
          }
          return 'connected';
        },
        {
          label: 'job-store-readiness',
          initialDelayMs: 250,
          maxDelayMs: 2_000,
          maxElapsedMs: 30_000,
          now: () => nowMs,
          sleep: async (ms) => {
            sleeps.push(ms);
            nowMs += ms;
          },
          random: () => 0.5,
        },
      );
      expect(result).toBe('connected');
      expect(attempts).toBe(4);
      expect(sleeps).toEqual([188, 375, 750]);
      expect(logged).toHaveLength(3);
      for (const line of logged) {
        expect(line).not.toContain('secret-user');
        expect(line).not.toContain('secret-pass');
        expect(line).not.toContain('db.internal');
        expect(JSON.parse(line)).toMatchObject({
          event: 'archimancy-postgres-startup-retry',
          label: 'job-store-readiness',
          code: '08P01',
        });
      }
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('fails fast on permanent errors on attempt 1 with zero retries or delays', async () => {
    const sleeps: number[] = [];
    const retries: number[] = [];
    const permanent = Object.assign(new Error('password authentication failed'), { code: '28P01' });
    let attempts = 0;
    await expect(
      retryTransientPostgresStartup(
        async () => {
          attempts += 1;
          throw permanent;
        },
        {
          sleep: async (ms) => { sleeps.push(ms); },
          onRetry: (info) => { retries.push(info.attempt); },
        },
      ),
    ).rejects.toBe(permanent);
    expect(attempts).toBe(1);
    expect(sleeps).toEqual([]);
    expect(retries).toEqual([]);
  });

  it('rethrows after maxElapsedMs when transient 08P01 never recovers', async () => {
    let nowMs = 0;
    const sleeps: number[] = [];
    const transient = Object.assign(new Error('server_login_retry'), { code: '08P01' });
    let attempts = 0;
    await expect(
      retryTransientPostgresStartup(
        async () => {
          attempts += 1;
          throw transient;
        },
        {
          maxElapsedMs: 1_000,
          initialDelayMs: 400,
          maxDelayMs: 1_000,
          now: () => nowMs,
          sleep: async (ms) => {
            sleeps.push(ms);
            nowMs += ms;
          },
          random: () => 1,
          onRetry: () => {},
        },
      ),
    ).rejects.toBe(transient);
    expect(nowMs).toBe(1_000);
    expect(sleeps).toEqual([400, 600]);
    expect(attempts).toBe(3);
  });
});
