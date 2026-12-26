import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyMainCiGreen } from './verify-main-ci-green.mjs';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const REPO = 'example-org/example-repo';
const TOKEN = 'test-token-value';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeRun(overrides = {}) {
  return {
    id: 100,
    run_attempt: 1,
    event: 'push',
    head_branch: 'main',
    head_sha: SHA,
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-26T01:00:00Z',
    html_url: 'https://github.com/example-org/example-repo/actions/runs/100',
    ...overrides,
  };
}

test('passes when the latest push run on main for the release SHA completed with success', async () => {
  let capturedUrl = '';
  let capturedAuth = '';
  const result = await verifyMainCiGreen({
    repository: REPO,
    token: TOKEN,
    headSha: SHA,
    fetchImpl: async (url, init) => {
      capturedUrl = String(url);
      capturedAuth = init.headers.Authorization;
      assert.ok(init.signal instanceof AbortSignal);
      return jsonResponse({ workflow_runs: [makeRun()] });
    },
  });
  assert.equal(capturedUrl, `https://api.github.com/repos/${REPO}/actions/workflows/ci.yml/runs?head_sha=${SHA}&branch=main&per_page=100`);
  assert.equal(capturedAuth, `Bearer ${TOKEN}`);
  assert.equal(result.ok, true);
  assert.equal(result.runId, 100);
  assert.equal(result.conclusion, 'success');
});

test('passes when an earlier run failed and a newer workflow_dispatch or push run on main succeeded', async () => {
  const result = await verifyMainCiGreen({
    repository: REPO,
    token: TOKEN,
    headSha: SHA,
    fetchImpl: async () => jsonResponse({
      workflow_runs: [
        makeRun({ id: 101, conclusion: 'failure', created_at: '2026-12-26T01:00:00Z' }),
        makeRun({ id: 102, event: 'workflow_dispatch', conclusion: 'success', created_at: '2026-12-26T01:30:00Z', html_url: 'https://github.com/example-org/example-repo/actions/runs/102' }),
      ],
    }),
  });
  assert.equal(result.runId, 102);
  assert.equal(result.event, 'workflow_dispatch');
});

test('fails closed when the latest run on main failed even if an earlier run succeeded', async () => {
  await assert.rejects(
    verifyMainCiGreen({
      repository: REPO,
      token: TOKEN,
      headSha: SHA,
      fetchImpl: async () => jsonResponse({
        workflow_runs: [
          makeRun({ id: 201, conclusion: 'success', created_at: '2026-12-26T01:00:00Z' }),
          makeRun({ id: 202, conclusion: 'failure', created_at: '2026-12-26T02:00:00Z', html_url: 'https://github.com/example-org/example-repo/actions/runs/202' }),
        ],
      }),
    }),
    /MAIN_CI_FAILED.*failure.*runs\/202/u,
  );
});

test('fails closed when the latest run is still in progress or queued', async () => {
  await assert.rejects(
    verifyMainCiGreen({
      repository: REPO,
      token: TOKEN,
      headSha: SHA,
      fetchImpl: async () => jsonResponse({
        workflow_runs: [
          makeRun({ id: 300, status: 'in_progress', conclusion: null, html_url: 'https://github.com/example-org/example-repo/actions/runs/300' }),
        ],
      }),
    }),
    /MAIN_CI_NOT_COMPLETED.*in_progress.*runs\/300/u,
  );
});

test('fails closed when no qualifying main run exists for the release SHA', async () => {
  await assert.rejects(
    verifyMainCiGreen({
      repository: REPO,
      token: TOKEN,
      headSha: SHA,
      fetchImpl: async () => jsonResponse({ workflow_runs: [] }),
    }),
    /MAIN_CI_NOT_FOUND/u,
  );
});

test('ignores pull_request and non-main runs so they cannot satisfy the main release gate', async () => {
  await assert.rejects(
    verifyMainCiGreen({
      repository: REPO,
      token: TOKEN,
      headSha: SHA,
      fetchImpl: async () => jsonResponse({
        workflow_runs: [
          makeRun({ id: 400, event: 'pull_request', head_branch: 'main' }),
          makeRun({ id: 401, event: 'push', head_branch: 'feature-branch' }),
          makeRun({ id: 402, event: 'push', head_branch: 'main', head_sha: 'ffffffffffffffffffffffffffffffffffffffff' }),
        ],
      }),
    }),
    /MAIN_CI_NOT_FOUND/u,
  );
});

test('fails closed and cancels body on HTTP errors, network errors, and invalid inputs', async () => {
  let bodyCancelled = false;
  await assert.rejects(
    verifyMainCiGreen({
      repository: REPO,
      token: TOKEN,
      headSha: SHA,
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        body: {
          cancel: async () => {
            bodyCancelled = true;
          },
        },
      }),
    }),
    /MAIN_CI_API_ERROR.*HTTP 503/u,
  );
  assert.equal(bodyCancelled, true);

  await assert.rejects(
    verifyMainCiGreen({
      repository: REPO,
      token: TOKEN,
      headSha: SHA,
      fetchImpl: async () => {
        throw new Error('socket hang up');
      },
    }),
    /MAIN_CI_API_ERROR.*socket hang up/u,
  );

  await assert.rejects(
    verifyMainCiGreen({ repository: REPO, token: '', headSha: SHA }),
    /MAIN_CI_CONFIG_INVALID.*missing GITHUB_TOKEN/u,
  );
  await assert.rejects(
    verifyMainCiGreen({ repository: REPO, token: TOKEN, headSha: 'not-a-sha' }),
    /MAIN_CI_CONFIG_INVALID.*invalid release commit SHA/u,
  );
});
