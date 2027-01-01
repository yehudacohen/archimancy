import { createHash } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calculateShardRange, COMPILER_INTEGRATION_EXCLUDES } from './run-implemented-tests.mjs';

export const CI_TEST_SHARD_COUNT = 16;
export const FULL_CI_LABEL = 'run-full-ci';
export const RELEASE_BRANCH_PREFIX = 'release/';

const COMPILER_INTEGRATION_EXCLUDE_SET = new Set(COMPILER_INTEGRATION_EXCLUDES);
const PLAYWRIGHT_TEST_IMPORT_PATTERN = /(?:from\s+['"]@playwright\/test['"]|import\(\s*['"]@playwright\/test['"]\s*\))/u;

/**
 * Parses pull-request labels from an array of strings/objects, JSON array text,
 * or a comma-separated string.
 */
export function parseCiLabels(raw) {
  if (Array.isArray(raw)) {
    return raw
      .map((entry) => {
        if (typeof entry === 'string') return entry.trim();
        if (entry && typeof entry === 'object' && typeof entry.name === 'string') return entry.name.trim();
        return '';
      })
      .filter(Boolean);
  }
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null') return [];
  if (trimmed.startsWith('[')) {
    try {
      return parseCiLabels(JSON.parse(trimmed));
    } catch {
      return [];
    }
  }
  return trimmed.split(',').map((entry) => entry.trim()).filter(Boolean);
}

/**
 * Determines whether full remote CI (all build, typecheck, Rust, package,
 * compiler, and test-shard jobs) should run.
 *
 * Fail-closed: any non-`pull_request` event (including `push`,
 * `workflow_dispatch`, `workflow_call`, missing, or unknown events) runs full
 * CI. On `pull_request`, full CI runs for `release/*` branches (with a
 * non-empty branch suffix) on all actions, and for PRs carrying the
 * `run-full-ci` label on non-`opened` actions (on `opened`, `CI (Full Label)`
 * triggers full CI once via the accompanying `labeled` event so opening a PR
 * with `--label run-full-ci` never launches duplicate full CI runs).
 */
export function shouldRunFullRemoteCi({ eventName, eventAction, headRef, labels } = {}) {
  if (eventName !== 'pull_request') return true;
  if (typeof headRef === 'string') {
    const branch = headRef.trim();
    if (branch.startsWith(RELEASE_BRANCH_PREFIX) && branch.length > RELEASE_BRANCH_PREFIX.length) {
      return true;
    }
  }
  if (eventAction === 'opened') return false;
  return parseCiLabels(labels).includes(FULL_CI_LABEL);
}

/**
 * Computes which 1-based Vitest shards contain at least one sharded
 * `*.{proxy,vertical}.test.ts` file importing `@playwright/test`.
 * Returns a comma-wrapped string such as `,2,9,` (or `''` if none) so GitHub
 * Actions expressions can test exact shard membership with `contains(...)`.
 */
export function computePlaywrightShards(rootDir, totalShards = CI_TEST_SHARD_COUNT) {
  const files = [];

  function walk(dir) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!/\.(?:proxy|vertical)\.test\.ts$/u.test(entry.name)) continue;
      const relPath = fullPath.slice(rootDir.length + 1).replace(/\\/gu, '/');
      if (relPath.startsWith('packages/internal-research/')) continue;
      if (COMPILER_INTEGRATION_EXCLUDE_SET.has(relPath)) continue;
      files.push({ relPath, fullPath });
    }
  }

  walk(join(rootDir, 'packages'));
  if (files.length === 0) return '';

  // Mirrors Vitest BaseSequencer.shard sorting by sha1 of root-relative spec path.
  const ordered = files
    .map((entry) => ({
      ...entry,
      hash: createHash('sha1').update(`/${entry.relPath}`).digest('hex'),
    }))
    .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));

  const playwrightIndices = new Set();
  for (let i = 0; i < ordered.length; i += 1) {
    const content = readFileSync(ordered[i].fullPath, 'utf8');
    if (PLAYWRIGHT_TEST_IMPORT_PATTERN.test(content)) {
      playwrightIndices.add(i);
    }
  }
  if (playwrightIndices.size === 0) return '';

  const matchingShards = [];
  for (let shard = 1; shard <= totalShards; shard += 1) {
    const [start, end] = calculateShardRange(ordered.length, shard, totalShards);
    for (let i = start; i < end; i += 1) {
      if (playwrightIndices.has(i)) {
        matchingShards.push(shard);
        break;
      }
    }
  }
  return matchingShards.length > 0 ? `,${matchingShards.join(',')},` : '';
}

/**
 * Resolves the CI execution gate for a given event, head branch, and label list.
 */
export function resolveCiScope({ eventName, eventAction, headRef, labels } = {}) {
  return {
    runFullCi: shouldRunFullRemoteCi({ eventName, eventAction, headRef, labels }),
  };
}

function parseArgs(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--event' && argv[i + 1]) {
      parsed.eventName = argv[++i];
    } else if (arg === '--action' && argv[i + 1]) {
      parsed.eventAction = argv[++i];
    } else if (arg === '--head-ref' && argv[i + 1]) {
      parsed.headRefName = argv[++i];
    } else if (arg === '--labels' && argv[i + 1]) {
      parsed.labels = argv[++i];
    } else if (arg === '--root' && argv[i + 1]) {
      parsed.rootDir = argv[++i];
    }
  }
  return parsed;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const rootDir = resolve(args.rootDir ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  const eventName = args.eventName ?? process.env.GITHUB_EVENT_NAME ?? '';
  const eventAction = args.eventAction ?? process.env.ARCHIMANCY_CI_EVENT_ACTION;
  const headRefName = args.headRefName ?? process.env.ARCHIMANCY_CI_HEAD_REF;
  const labels = args.labels ?? process.env.ARCHIMANCY_CI_LABELS;

  const scope = resolveCiScope({ eventName, eventAction, headRef: headRefName, labels });
  const playwrightShards = scope.runFullCi
    ? computePlaywrightShards(rootDir, CI_TEST_SHARD_COUNT)
    : '';
  const outputs = {
    run_full_ci: String(scope.runFullCi),
    playwright_shards: playwrightShards,
  };

  if (process.env.GITHUB_OUTPUT) {
    const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join('');
    appendFileSync(process.env.GITHUB_OUTPUT, lines, 'utf8');
  }

  process.stdout.write(`${JSON.stringify(outputs, null, 2)}\n`);
}
