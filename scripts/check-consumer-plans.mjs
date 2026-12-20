#!/usr/bin/env node
// The consumer plan check: the neutral plan-check suites, then every configured product fixture replayed with this
// checkout's framework code against the cluster facts. No cloud call, no package build.
//   ARCHIMANCY_CONSUMER_PLAN_FIXTURES  fixture directories or s3://<bucket>/<key> locations, separated by commas or
//                                    whitespace (products record them with `archimancy deploy --plan-only
//                                    --record-plan-fixture <dir>` and store them with `archimancy plan-fixture-publish`)
//   ARCHIMANCY_CONSUMER_PLAN_FIXTURE_ACCOUNT / _REGION (or AWS_REGION)  the bucket owner and region for s3:// fixtures;
//                                    credentials come from the standard chain (AWS_PROFILE, or a cloud job's identity)
//   ARCHIMANCY_CONSUMER_PLAN_FIXTURE_CACHE  where fetched fixtures are kept (default ~/.cache/archimancy/consumer-plan-fixtures)
//   ARCHIMANCY_CONSUMER_PLAN_FACTS     optional platform outputs file to check against instead of each fixture's own
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const fixtures = (process.env.ARCHIMANCY_CONSUMER_PLAN_FIXTURES ?? '').split(/[\s,]+/u).filter(Boolean);
const missing = fixtures.filter(path => !path.startsWith('s3://') && !existsSync(join(path, 'fixture.json')));
if (missing.length) {
  console.error(`check:consumer-plans: not fixture directories: ${missing.join(', ')}`);
  process.exit(2);
}
console.log(fixtures.length
  ? `check:consumer-plans: replaying ${fixtures.length} product fixture(s).`
  : 'check:consumer-plans: no product fixtures configured (ARCHIMANCY_CONSUMER_PLAN_FIXTURES); running the neutral suites only.');
const files = [
  'packages/deployment-compiler/test/consumer-plan-checks.vertical.test.ts',
  'packages/cli/test/consumer-plan-fixture.vertical.test.ts',
  'packages/cli/test/consumer-plan-fixture-store.vertical.test.ts',
  'packages/cli/test/consumer-plan-gate.vertical.test.ts',
];
const child = spawn(process.execPath, [join(root, 'scripts/run-vitest-files.mjs'), ...files], { cwd: root, stdio: 'inherit', env: process.env });
child.on('close', code => process.exit(code ?? 1));
