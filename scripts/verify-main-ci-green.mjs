import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SHA_PATTERN = /^[0-9a-f]{40}$/iu;
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const ALLOWED_EVENTS = new Set(['push', 'workflow_dispatch']);
const DEFAULT_API_BASE_URL = 'https://api.github.com';
const DEFAULT_WORKFLOW = 'ci.yml';
const DEFAULT_BRANCH = 'main';
const DEFAULT_TIMEOUT_MS = 15_000;

function compareRunsNewestFirst(left, right) {
  const leftTime = Date.parse(String(left?.created_at ?? ''));
  const rightTime = Date.parse(String(right?.created_at ?? ''));
  const leftValid = Number.isFinite(leftTime) ? leftTime : 0;
  const rightValid = Number.isFinite(rightTime) ? rightTime : 0;
  if (rightValid !== leftValid) return rightValid - leftValid;
  return Number(right?.id ?? 0) - Number(left?.id ?? 0);
}

/**
 * Verifies via the GitHub Actions API that the full `ci.yml` workflow on `main`
 * (triggered by `push` or `workflow_dispatch`, never `pull_request`) has a
 * completed `success` latest run for the exact release commit SHA.
 */
export async function verifyMainCiGreen(options = {}) {
  const repository = options.repository ?? '';
  const token = options.token ?? '';
  const headSha = (options.headSha ?? '').toLowerCase();
  const branch = options.branch ?? DEFAULT_BRANCH;
  const workflow = options.workflow ?? DEFAULT_WORKFLOW;
  const apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/u, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (!REPO_PATTERN.test(repository)) {
    throw new Error(`MAIN_CI_CONFIG_INVALID: invalid GITHUB_REPOSITORY "${repository}" (expected owner/repo).`);
  }
  if (!token) {
    throw new Error('MAIN_CI_CONFIG_INVALID: missing GITHUB_TOKEN or GH_TOKEN for actions:read verification.');
  }
  if (!SHA_PATTERN.test(headSha)) {
    throw new Error(`MAIN_CI_CONFIG_INVALID: invalid release commit SHA "${headSha}" (expected 40-char hex SHA).`);
  }
  if (!branch || typeof branch !== 'string') {
    throw new Error('MAIN_CI_CONFIG_INVALID: branch must be a non-empty string.');
  }
  if (!workflow || typeof workflow !== 'string') {
    throw new Error('MAIN_CI_CONFIG_INVALID: workflow must be a non-empty string.');
  }
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0) {
    throw new Error('MAIN_CI_CONFIG_INVALID: requestTimeoutMs must be a positive integer.');
  }

  const url = `${apiBaseUrl}/repos/${repository}/actions/workflows/${encodeURIComponent(workflow)}/runs`
    + `?head_sha=${encodeURIComponent(headSha)}&branch=${encodeURIComponent(branch)}&per_page=100`;

  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`MAIN_CI_API_ERROR: failed to query ${workflow} runs for ${headSha}: ${detail}`);
  }

  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error(`MAIN_CI_API_ERROR: GitHub Actions API returned HTTP ${response.status} querying ${workflow} runs for ${headSha}.`);
  }

  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`MAIN_CI_API_ERROR: invalid JSON from GitHub Actions API: ${detail}`);
  }

  const runs = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : [];
  const qualifying = runs
    .filter((run) =>
      run
      && typeof run === 'object'
      && String(run.head_sha ?? '').toLowerCase() === headSha
      && run.head_branch === branch
      && ALLOWED_EVENTS.has(run.event),
    )
    .sort(compareRunsNewestFirst);

  if (qualifying.length === 0) {
    throw new Error(
      `MAIN_CI_NOT_FOUND: no completed ${workflow} run on branch "${branch}" (push or workflow_dispatch) found for release commit ${headSha}. Release is blocked until full CI succeeds on ${branch}.`,
    );
  }

  const latest = qualifying[0];
  const runUrl = typeof latest.html_url === 'string' && latest.html_url.length > 0
    ? latest.html_url
    : `run #${String(latest.id ?? 'unknown')}`;

  if (latest.status !== 'completed') {
    throw new Error(
      `MAIN_CI_NOT_COMPLETED: latest ${workflow} run on "${branch}" for ${headSha} has status "${String(latest.status)}" (${runUrl}). Wait for full CI to complete before releasing.`,
    );
  }

  if (latest.conclusion !== 'success') {
    throw new Error(
      `MAIN_CI_FAILED: latest ${workflow} run on "${branch}" for ${headSha} concluded with "${String(latest.conclusion)}" (${runUrl}). Release is blocked until full CI passes on ${branch}.`,
    );
  }

  return {
    ok: true,
    runId: latest.id,
    runAttempt: latest.run_attempt ?? 1,
    event: latest.event,
    headBranch: latest.head_branch,
    headSha,
    status: latest.status,
    conclusion: latest.conclusion,
    htmlUrl: typeof latest.html_url === 'string' ? latest.html_url : '',
  };
}

async function main() {
  const headSha = (
    process.env.ARCHIMANCY_RELEASE_SHA
    || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' })
  ).trim();
  const repository = process.env.GITHUB_REPOSITORY ?? '';
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  const branch = process.env.ARCHIMANCY_MAIN_CI_BRANCH || DEFAULT_BRANCH;
  const workflow = process.env.ARCHIMANCY_MAIN_CI_WORKFLOW || DEFAULT_WORKFLOW;
  const apiBaseUrl = process.env.GITHUB_API_URL || DEFAULT_API_BASE_URL;

  const result = await verifyMainCiGreen({
    repository,
    token,
    headSha,
    branch,
    workflow,
    apiBaseUrl,
  });
  console.log(
    `Verified green ${workflow} run on ${result.headBranch} (${result.event}) for ${result.headSha}: ${result.htmlUrl || `run #${result.runId}`}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
