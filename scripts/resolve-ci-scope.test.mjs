import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CI_TEST_SHARD_COUNT,
  computePlaywrightShards,
  FULL_CI_LABEL,
  parseCiLabels,
  resolveCiScope,
  shouldRunFullRemoteCi,
} from './resolve-ci-scope.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

test('parseCiLabels handles arrays of strings/objects, JSON strings, CSV, null, and invalid JSON', () => {
  assert.deepEqual(parseCiLabels(['bug', FULL_CI_LABEL]), ['bug', FULL_CI_LABEL]);
  assert.deepEqual(parseCiLabels([{ name: FULL_CI_LABEL }, { name: 'docs' }]), [FULL_CI_LABEL, 'docs']);
  assert.deepEqual(parseCiLabels(`["bug","${FULL_CI_LABEL}"]`), ['bug', FULL_CI_LABEL]);
  assert.deepEqual(parseCiLabels(`bug, ${FULL_CI_LABEL}`), ['bug', FULL_CI_LABEL]);
  assert.deepEqual(parseCiLabels('null'), []);
  assert.deepEqual(parseCiLabels(''), []);
  assert.deepEqual(parseCiLabels('[invalid'), []);
  assert.deepEqual(parseCiLabels(undefined), []);
});

test('gates full remote CI to push, workflow_dispatch, workflow_call, release/* PRs, run-full-ci label, and fails closed on missing/unknown events', () => {
  assert.equal(shouldRunFullRemoteCi({ eventName: 'push', headRef: 'main', labels: [] }), true);
  assert.deepEqual(resolveCiScope({ eventName: 'push', headRef: 'main', labels: [] }), { runFullCi: true });

  assert.equal(shouldRunFullRemoteCi({ eventName: 'workflow_dispatch', headRef: 'feat/foo', labels: [] }), true);
  assert.deepEqual(resolveCiScope({ eventName: 'workflow_dispatch', headRef: 'feat/foo', labels: [] }), { runFullCi: true });

  assert.equal(shouldRunFullRemoteCi({ eventName: 'workflow_call', headRef: 'feat/foo', labels: [] }), true);
  assert.deepEqual(resolveCiScope({ eventName: 'workflow_call', headRef: 'feat/foo', labels: [] }), { runFullCi: true });

  assert.equal(shouldRunFullRemoteCi({ eventName: 'pull_request', eventAction: 'opened', headRef: 'release/v0.1.23', labels: [] }), true);
  assert.deepEqual(resolveCiScope({ eventName: 'pull_request', eventAction: 'opened', headRef: 'release/v0.1.23', labels: [] }), { runFullCi: true });
  // Release PRs opened with run-full-ci still run full CI via `CI` (and `ci-full-label.yml` skips release/*).
  assert.equal(shouldRunFullRemoteCi({ eventName: 'pull_request', eventAction: 'opened', headRef: 'release/v0.1.23', labels: [FULL_CI_LABEL] }), true);
  assert.equal(shouldRunFullRemoteCi({ eventName: 'pull_request', eventAction: 'opened', headRef: 'release/', labels: [] }), false);

  // Opening a non-release PR with run-full-ci already attached defers full CI to CI (Full Label)'s `labeled` event
  // so `gh pr create --label run-full-ci` never launches duplicate full CI runs.
  assert.equal(shouldRunFullRemoteCi({ eventName: 'pull_request', eventAction: 'opened', headRef: 'feat/foo', labels: [FULL_CI_LABEL] }), false);
  assert.deepEqual(
    resolveCiScope({ eventName: 'pull_request', eventAction: 'opened', headRef: 'feat/foo', labels: [FULL_CI_LABEL] }),
    { runFullCi: false },
  );

  for (const eventAction of ['synchronize', 'reopened', undefined]) {
    for (const labelInput of [
      [FULL_CI_LABEL],
      [{ name: FULL_CI_LABEL }],
      JSON.stringify(['documentation', FULL_CI_LABEL]),
      `documentation,${FULL_CI_LABEL}`,
    ]) {
      assert.equal(shouldRunFullRemoteCi({ eventName: 'pull_request', eventAction, headRef: 'feat/foo', labels: labelInput }), true);
      assert.deepEqual(
        resolveCiScope({ eventName: 'pull_request', eventAction, headRef: 'feat/foo', labels: labelInput }),
        { runFullCi: true },
      );
    }
  }

  for (const headRef of ['feat/foo', 'fix/bar', 'chore/cleanup']) {
    assert.equal(shouldRunFullRemoteCi({ eventName: 'pull_request', headRef, labels: ['enhancement'] }), false);
    assert.deepEqual(
      resolveCiScope({ eventName: 'pull_request', headRef, labels: ['enhancement'] }),
      { runFullCi: false },
    );
  }

  for (const eventName of [undefined, '', 'schedule', 'merge_group', 'unknown_event']) {
    assert.equal(shouldRunFullRemoteCi({ eventName, headRef: 'feat/foo', labels: [] }), true);
    assert.deepEqual(
      resolveCiScope({ eventName, headRef: 'feat/foo', labels: [] }),
      { runFullCi: true },
    );
  }
});

test('CLI emits minimal run_full_ci and playwright_shards outputs without unreachable affected-package keys', () => {
  const run = (env) => JSON.parse(
    execFileSync(process.execPath, [join(repoRoot, 'scripts/resolve-ci-scope.mjs')], {
      cwd: repoRoot,
      env: { ...process.env, GITHUB_OUTPUT: '', ...env },
      encoding: 'utf8',
    }),
  );

  const light = run({
    GITHUB_EVENT_NAME: 'pull_request',
    ARCHIMANCY_CI_HEAD_REF: 'feat/demo',
    ARCHIMANCY_CI_LABELS: '[]',
  });
  assert.deepEqual(light, { run_full_ci: 'false', playwright_shards: '' });

  const fullRelease = run({
    GITHUB_EVENT_NAME: 'pull_request',
    ARCHIMANCY_CI_HEAD_REF: 'release/v0.1.23',
    ARCHIMANCY_CI_LABELS: '[]',
  });
  assert.equal(fullRelease.run_full_ci, 'true');
  assert.match(fullRelease.playwright_shards, /^,(?:\d+,)+$/u);
  assert.deepEqual(Object.keys(fullRelease).sort(), ['playwright_shards', 'run_full_ci']);
});

test('computePlaywrightShards narrows Chromium installs to Playwright shards only', () => {
  const shards = computePlaywrightShards(repoRoot, CI_TEST_SHARD_COUNT);
  const indices = shards.split(',').filter(Boolean).map(Number);
  assert.ok(indices.length >= 1 && indices.length <= 2, `expected 1-2 Playwright shards out of ${CI_TEST_SHARD_COUNT}, got ${shards}`);
  for (const idx of indices) {
    assert.ok(idx >= 1 && idx <= CI_TEST_SHARD_COUNT);
  }
});

test('ci.yml removes dead affected-package paths, omits labeled trigger, and supports workflow_call', () => {
  const ciYaml = readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf8');
  assert.doesNotMatch(ciYaml, /&&\s*(?:0|''|""|false)\s*\|\|/u);
  assert.doesNotMatch(ciYaml, /release_bump_only/u);
  assert.doesNotMatch(ciYaml, /ARCHIMANCY_CI_BEFORE/u);
  assert.doesNotMatch(ciYaml, /affected_packages|typecheck_units|run_compiler_suites|run_packages_and_perf|run_package_consumer_smoke|run_full_typecheck|run_rust|need_playwright/u);
  assert.doesNotMatch(ciYaml, /bun run typecheck:examples/u);
  assert.doesNotMatch(ciYaml, /bun run test:implemented/u);
  assert.doesNotMatch(ciYaml, /ARCHIMANCY_TEST_MAX_WORKERS:|ARCHIMANCY_TEST_MAX_OLD_SPACE_MB:/u);

  // `ci.yml` never subscribes to `labeled`, so unrelated labels cannot create skipped check-runs that mask failures.
  assert.match(ciYaml, /types:\s*\[opened,\s*synchronize,\s*reopened\]/u);
  assert.doesNotMatch(ciYaml, /\blabeled\b/u);
  assert.match(ciYaml, /\bworkflow_call:/u);
  assert.match(ciYaml, /cancel-in-progress:\s*\$\{\{\s*github\.event_name == 'pull_request'\s*\}\}/u);
  assert.match(ciYaml, /run_full_ci:\s*\$\{\{\s*steps\.resolve\.outputs\.run_full_ci\s*\}\}/u);
  assert.match(ciYaml, /playwright_shards:\s*\$\{\{\s*steps\.resolve\.outputs\.playwright_shards\s*\}\}/u);
  assert.match(ciYaml, /ARCHIMANCY_CI_EVENT_ACTION:\s*\$\{\{\s*github\.event\.action\s*\}\}/u);
  assert.match(ciYaml, /ARCHIMANCY_CI_HEAD_REF:\s*\$\{\{\s*github\.head_ref\s*\}\}/u);
  assert.match(ciYaml, /ARCHIMANCY_CI_LABELS:\s*\$\{\{\s*toJSON\(github\.event\.pull_request\.labels\.\*\.name\)\s*\}\}/u);

  assert.match(ciYaml, /name:\s*Typecheck \(shard \$\{\{ matrix\.shard \}\}\/3\)/u);
  assert.match(ciYaml, /ARCHIMANCY_TYPECHECK_SHARDS:\s*'3'/u);
  assert.match(ciYaml, /name:\s*Lint and contract checks/u);
  assert.match(ciYaml, /bun run check:examples:typecheck/u);
  assert.match(ciYaml, /ARCHIMANCY_CI_FULL_TYPECHECK_DONE:\s*'1'/u);
  assert.match(
    ciYaml,
    /- name: Lightweight PR static, hygiene, docs, and release checks\n\s+if: needs\.scope\.outputs\.run_full_ci != 'true'[\s\S]*?bun run check:release/u,
  );
  assert.match(ciYaml, /name:\s*Tests \(shard \$\{\{ matrix\.shard \}\}\/16\)/u);
  assert.match(ciYaml, /ARCHIMANCY_TEST_SHARDS:\s*'16'/u);
  assert.match(ciYaml, /ARCHIMANCY_TEST_AFFECTED_PACKAGES:\s*'\*'/u);
  assert.match(ciYaml, /key:\s*workspace-dist-\$\{\{ runner\.os \}\}-\$\{\{ github\.sha \}\}/u);
  assert.match(ciYaml, /key:\s*playwright-chromium-\$\{\{ runner\.os \}\}-\$\{\{ steps\.playwright-version\.outputs\.version \}\}/u);
  assert.match(ciYaml, /contains\(needs\.scope\.outputs\.playwright_shards,\s*format\(',\{0\},',\s*matrix\.shard\)\)/u);
  assert.match(ciYaml, /name:\s*Compiler integration suites \(group \$\{\{ matrix\.group \}\}\/2\)/u);
  assert.match(ciYaml, /ARCHIMANCY_COMPILER_SUITE_GROUPS:\s*'2'/u);
  assert.match(ciYaml, /key:\s*rust-cargo-\$\{\{ runner\.os \}\}-\$\{\{ hashFiles\('\*\*\/Cargo\.lock'\) \}\}/u);

  for (const jobName of ['build', 'typecheck', 'test-shards', 'test-compiler-suites', 'packages-and-perf', 'package-consumer-smoke', 'rust']) {
    const start = ciYaml.indexOf(`  ${jobName}:`);
    assert.ok(start > -1, `missing job ${jobName}`);
    const header = ciYaml.slice(start, start + 300);
    assert.match(header, /needs\.scope\.outputs\.run_full_ci == 'true'/u, `expected ${jobName} gated on run_full_ci == 'true'`);
  }

  const shardsStart = ciYaml.indexOf('  test-shards:');
  const compilerSuitesStart = ciYaml.indexOf('  test-compiler-suites:');
  assert.ok(shardsStart > -1 && compilerSuitesStart > shardsStart);
  const shardsSection = ciYaml.slice(shardsStart, compilerSuitesStart);
  const pgStepIndex = shardsSection.indexOf('- name: Add PostgreSQL server binaries to PATH');
  const runShardIndex = shardsSection.indexOf('- name: Run implemented test shard');
  assert.ok(pgStepIndex > -1 && runShardIndex > pgStepIndex);
  const pgStep = shardsSection.slice(pgStepIndex, runShardIndex);
  assert.match(pgStep, /\/usr\/lib\/postgresql\/\*\/bin/u);
  assert.match(pgStep, /GITHUB_PATH/u);
  assert.match(pgStep, /apt-get install -y --no-install-recommends postgresql/u);
  for (const binary of ['initdb', 'postgres', 'pg_ctl', 'psql']) {
    assert.match(pgStep, new RegExp(`command -v ${binary} && ${binary} --version`, 'u'));
  }
});

test('ci-full-label.yml isolates labeled events under a separate workflow name without cancelling active runs', () => {
  const labelWorkflow = readFileSync(join(repoRoot, '.github/workflows/ci-full-label.yml'), 'utf8');
  assert.match(labelWorkflow, /^name:\s*CI \(Full Label\)$/mu);
  assert.match(labelWorkflow, /types:\s*\[labeled\]/u);
  assert.match(
    labelWorkflow,
    /group:\s*ci-full-label-\$\{\{\s*\(github\.event\.label\.name == 'run-full-ci' && !startsWith\(github\.head_ref, 'release\/'\)\) && github\.ref \|\| format\('noop-\{0\}', github\.run_id\)\s*\}\}/u,
  );
  assert.match(labelWorkflow, /cancel-in-progress:\s*\$\{\{\s*github\.event\.label\.name == 'run-full-ci' && !startsWith\(github\.head_ref, 'release\/'\)\s*\}\}/u);
  assert.match(labelWorkflow, /permissions:\n\s+contents:\s*read/u);
  assert.match(labelWorkflow, /if:\s*github\.event\.label\.name == 'run-full-ci' && !startsWith\(github\.head_ref, 'release\/'\)/u);
  assert.match(labelWorkflow, /uses:\s*\.\/\.github\/workflows\/ci\.yml/u);
  assert.doesNotMatch(labelWorkflow, /&&\s*(?:0|''|""|false)\s*\|\|/u);
});
