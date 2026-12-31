import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const validDigest = `sha256:${'a'.repeat(64)}`;
const otherDigest = `sha256:${'b'.repeat(64)}`;

function extractStepRun(workflowPath, stepName) {
  const source = readFileSync(workflowPath, 'utf8');
  const marker = `- name: ${stepName}`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `missing step "${stepName}" in ${workflowPath}`);
  const runIdx = source.indexOf('run: |', start);
  assert.notEqual(runIdx, -1, `missing run block for "${stepName}" in ${workflowPath}`);
  const afterRun = source.slice(runIdx + 'run: |\n'.length).split('\n');
  const indentMatch = afterRun[0]?.match(/^(\s+)/u);
  assert.ok(indentMatch, 'expected indented run body');
  const indent = indentMatch[1];
  const lines = [];
  for (const line of afterRun) {
    if (line.length === 0) {
      lines.push('');
      continue;
    }
    if (!line.startsWith(indent)) break;
    lines.push(line.slice(indent.length));
  }
  return lines.join('\n');
}

function runWorkflowSnippet(script, { statuses = ['200'], manifestDigests = [validDigest], tagDigests = [validDigest], platforms = 'Platform: linux/amd64\nPlatform: linux/arm64\n', inspectErrors = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'archimancy-ghcr-retry-'));
  try {
    const binDir = join(dir, 'bin');
    const stateFile = join(dir, 'state.json');
    const githubOutput = join(dir, 'github_output');
    const githubSummary = join(dir, 'github_summary');
    const sleepLog = join(dir, 'sleeps');
    execFileSync('mkdir', ['-p', binDir]);
    writeFileSync(stateFile, JSON.stringify({ manifestCall: 0, inspectTagCall: 0, inspectDigestCall: 0 }));
    writeFileSync(githubOutput, '');
    writeFileSync(githubSummary, '');
    writeFileSync(sleepLog, '');

    const shimHelper = (name, body) => {
      const target = join(binDir, name);
      writeFileSync(target, `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(target, 0o755);
    };

    shimHelper('sleep', `echo "$1" >> "${sleepLog}"`);
    shimHelper('docker', `
if [[ "$1" == "logout" ]]; then exit 0; fi
if [[ "$1" == "buildx" && "$2" == "imagetools" && "$3" == "inspect" ]]; then
  node -e '
    const fs = require("node:fs");
    const state = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const target = process.argv[2];
    const fmt = process.argv[3] || "";
    const tagDigests = ${JSON.stringify(tagDigests)};
    const inspectErrors = ${JSON.stringify(inspectErrors)};
    if (target.includes("@")) {
      const i = state.inspectDigestCall++;
      fs.writeFileSync(process.argv[1], JSON.stringify(state));
      const err = inspectErrors[i];
      if (err) { process.stderr.write(err + "\\n"); process.exit(1); }
      process.stdout.write(${JSON.stringify(platforms)});
    } else {
      const i = state.inspectTagCall++;
      fs.writeFileSync(process.argv[1], JSON.stringify(state));
      const d = tagDigests[Math.min(i, tagDigests.length - 1)];
      if (d.startsWith("ERR:")) { process.stderr.write(d.slice(4) + "\\n"); process.exit(1); }
      process.stdout.write(fmt ? JSON.stringify(d) : d);
    }
  ' "${stateFile}" "$4" "\${6:-}"
  exit $?
fi
exit 1`);
    shimHelper('curl', `
if [[ "$*" == *"https://ghcr.io/token"* ]]; then
  echo '{"token":"anon-token"}'
  exit 0
fi
HEADERS_OUT=""
while (( $# > 0 )); do
  if [[ "$1" == "--dump-header" ]]; then HEADERS_OUT="$2"; shift 2; continue; fi
  shift
done
node -e '
  const fs = require("node:fs");
  const state = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const i = state.manifestCall++;
  fs.writeFileSync(process.argv[1], JSON.stringify(state));
  const statuses = ${JSON.stringify(statuses)};
  const digests = ${JSON.stringify(manifestDigests)};
  const status = statuses[Math.min(i, statuses.length - 1)];
  const digest = digests[Math.min(i, digests.length - 1)];
  if (status === "200" && process.argv[2]) {
    fs.writeFileSync(process.argv[2], "HTTP/2 200\\r\\ndocker-content-digest: " + digest + "\\r\\n");
  }
  process.stdout.write(status);
' "${stateFile}" "$HEADERS_OUT"`);

    const result = spawnSync('bash', ['-euo', 'pipefail', '-c', script], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        IMAGE: 'ghcr.io/yehudacohen/archimancy-operator-host',
        IMAGE_TAG: 'v0.1.21',
        DIGEST: validDigest,
        GITHUB_OUTPUT: githubOutput,
        GITHUB_STEP_SUMMARY: githubSummary,
      },
      encoding: 'utf8',
    });
    const sleeps = readFileSync(sleepLog, 'utf8').trim().split('\n').filter(Boolean);
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, sleeps, state, output: readFileSync(githubOutput, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const workflows = [
  ['.github/workflows/operator-host-image.yml', 'Verify anonymous access, platforms, and record digest'],
  ['.github/workflows/celld-operator-image.yml', 'Verify public platforms and record digest'],
  ['.github/workflows/deploy.yml', 'Verify immutable digest, anonymous access, and platforms'],
];

for (const [workflowPath, stepName] of workflows) {
  test(`${workflowPath}: retries transient 404/429/502/503 and verifies digest + both platforms`, () => {
    const script = extractStepRun(workflowPath, stepName);
    const res = runWorkflowSnippet(script, {
      statuses: ['404', '429', '502', '503', '200'],
      manifestDigests: ['ignored', 'ignored', 'ignored', 'ignored', validDigest],
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.state.manifestCall, 5);
    assert.deepEqual(res.sleeps, ['2', '4', '8', '10']);
    if (workflowPath !== '.github/workflows/deploy.yml') {
      assert.match(res.output, new RegExp(`digest=${validDigest}`, 'u'));
    }
  });

  test(`${workflowPath}: fails fast on non-retryable 403 and 401`, () => {
    const script = extractStepRun(workflowPath, stepName);
    for (const code of ['403', '401']) {
      const res = runWorkflowSnippet(script, { statuses: [code] });
      assert.notEqual(res.status, 0);
      assert.equal(res.state.manifestCall, 1);
      assert.deepEqual(res.sleeps, []);
      assert.match(res.stderr, new RegExp(`non-retryable.*HTTP ${code}`, 'u'));
    }
  });

  test(`${workflowPath}: fails loudly when digest mismatches or linux/arm64 is missing`, () => {
    const script = extractStepRun(workflowPath, stepName);
    const mismatch = runWorkflowSnippet(script, {
      statuses: ['200'],
      manifestDigests: [otherDigest],
      tagDigests: [validDigest],
    });
    assert.notEqual(mismatch.status, 0);
    assert.equal(mismatch.state.manifestCall, 10);

    const missingArm = runWorkflowSnippet(script, {
      statuses: ['200'],
      platforms: 'Platform: linux/amd64\n',
    });
    assert.notEqual(missingArm.status, 0);
  });
}

test('operator-host-image.yml: retries transient imagetools inspect failure and fails fast on unauthorized', () => {
  const script = extractStepRun('.github/workflows/operator-host-image.yml', 'Verify anonymous access, platforms, and record digest');
  const recovered = runWorkflowSnippet(script, {
    statuses: ['200'],
    inspectErrors: ['manifest unknown'],
  });
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(recovered.state.inspectDigestCall, 2);

  const authFail = runWorkflowSnippet(script, {
    statuses: ['200'],
    inspectErrors: ['unauthorized: access denied'],
  });
  assert.notEqual(authFail.status, 0);
  assert.equal(authFail.state.inspectDigestCall, 1);
  assert.deepEqual(authFail.sleeps, []);
});
