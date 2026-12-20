import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundedSetting, fileBatches, nodeOptionsWithHeap, runFileBatches } from './run-vitest-files.mjs';

const files = count => Array.from({ length: count }, (_, index) => `t${index}.test.ts`);

// A long list splits into even batches no larger than the bound; a short list stays one batch.
assert.deepEqual(fileBatches(files(3), 24), [files(3)]);
assert.deepEqual(fileBatches(files(112), 24).map(batch => batch.length), [23, 23, 23, 23, 20]);
assert.deepEqual(fileBatches(files(5), 2), [['t0.test.ts', 't1.test.ts'], ['t2.test.ts', 't3.test.ts'], ['t4.test.ts']]);
assert.deepEqual(fileBatches(files(112), 24).flat(), files(112));

// Each batch is its own process with the caller's options; a failing batch does not stop the rest,
// and the exit code is the first failure's.
const calls = [];
const lines = [];
const code = await runFileBatches({
  files: files(5),
  options: ['--maxWorkers=2'],
  batchFiles: 2,
  runBatch: async (batch, options) => { calls.push([batch, options]); return calls.length === 2 ? 3 : calls.length === 3 ? 4 : 0; },
  log: line => lines.push(line),
});
assert.equal(code, 3);
assert.equal(calls.length, 3);
assert.ok(calls.every(([, options]) => options.join() === '--maxWorkers=2'));
assert.equal(lines.length, 3);
assert.match(lines[1], /^run-vitest-files: batch 2\/3 \(2 files\) exit 3 in \d+s$/u);

// One batch prints nothing extra and passes vitest's code through.
lines.length = 0;
assert.equal(await runFileBatches({ files: files(2), options: [], batchFiles: 24, runBatch: async () => 0, log: line => lines.push(line) }), 0);
assert.equal(lines.length, 0);

// The heap limit replaces an inherited one and keeps other node options.
assert.equal(nodeOptionsWithHeap('--enable-source-maps --max-old-space-size=2048', 8192), '--enable-source-maps --max-old-space-size=8192');
assert.equal(nodeOptionsWithHeap(undefined, 4096), '--max-old-space-size=4096');
assert.equal(boundedSetting(undefined, 24, 1, 1000, 'X'), 24);
assert.throws(() => boundedSetting('0', 24, 1, 1000, 'X'), /X must be an integer between 1 and 1000/u);

// The guards still refuse before anything runs.
const script = join(dirname(fileURLToPath(import.meta.url)), 'run-vitest-files.mjs');
const empty = spawnSync(process.execPath, [script], { encoding: 'utf8' });
assert.equal(empty.status, 2);
assert.match(empty.stderr, /give one or more test files/u);
const directory = spawnSync(process.execPath, [script, 'packages'], { encoding: 'utf8' });
assert.equal(directory.status, 2);
assert.match(directory.stderr, /not an existing test file/u);
