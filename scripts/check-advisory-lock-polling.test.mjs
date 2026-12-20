import assert from 'node:assert/strict';
import test from 'node:test';
import { auditAdvisoryLockPollingSource } from './check-advisory-lock-polling.mjs';

test('rejects polling pg_try_advisory_xact_lock inside a retry loop without blocking pg_advisory_xact_lock', () => {
  const bad = `
    export async function acquire(sql) {
      for (;;) {
        const rows = await sql.unsafe('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired', ['k']);
        if (rows[0]?.acquired) return;
        await new Promise((r) => setTimeout(r, 25));
      }
    }
  `;
  const violations = auditAdvisoryLockPollingSource('packages/example/src/bad.ts', bad);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /polls pg_try_advisory_xact_lock inside a loop/u);
});

test('allows single-shot non-blocking pg_try_advisory_xact_lock outside loops', () => {
  const singleShot = `
    export async function pruneOnce(sql) {
      const rows = await sql.unsafe('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired', ['k']);
      if (!rows[0]?.acquired) return 0;
      return 1;
    }
  `;
  assert.deepEqual(auditAdvisoryLockPollingSource('packages/example/src/single.ts', singleShot), []);
});

test('allows two-step writer election that pairs pg_try_advisory_xact_lock with queued blocking pg_advisory_xact_lock', () => {
  const twoStep = `
    export async function prepare(sql) {
      while (true) {
        const rows = await sql.unsafe('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired', ['k.prepare']);
        if (!rows[0]?.acquired) continue;
        await sql.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['k']);
        return;
      }
    }
  `;
  assert.deepEqual(auditAdvisoryLockPollingSource('packages/example/src/two-step.ts', twoStep), []);
});
