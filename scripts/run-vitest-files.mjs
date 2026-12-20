#!/usr/bin/env node
// Runs vitest on an explicit list of test files and refuses anything that
// could fan out to the whole suite. A whole-suite run is a heavy run on the
// shared machine: take the heavy-window claim and call vitest directly.
//
// A long list runs as bounded batches, each in a fresh vitest process with its
// own heap, so one run over a hundred files cannot exhaust the main process.
// Every batch runs even when an earlier one fails; the exit code is the first
// failing batch's. ARCHIMANCY_VITEST_BATCH_FILES (default 24) sets the batch size
// and ARCHIMANCY_TEST_MAX_OLD_SPACE_MB (default 8192) each process's heap.
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function boundedSetting(raw, fallback, minimum, maximum, name) {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}.`);
  }
  return value;
}

export function fileBatches(files, batchFiles) {
  const count = Math.ceil(files.length / batchFiles);
  const size = Math.ceil(files.length / count);
  return Array.from({ length: count }, (_, index) => files.slice(index * size, (index + 1) * size));
}

export function nodeOptionsWithHeap(existing, heapMb) {
  const rest = (existing ?? '').replace(/(?:^|\s)--max-old-space-size(?:=|\s+)\d+(?=\s|$)/gu, ' ').trim();
  return [rest, `--max-old-space-size=${heapMb}`].filter(Boolean).join(' ');
}

// runBatch(files, options) resolves to an exit code; log receives one line per batch.
export async function runFileBatches({ files, options, batchFiles, runBatch, log }) {
  const batches = fileBatches(files, batchFiles);
  let firstFailure = 0;
  for (const [index, batch] of batches.entries()) {
    const started = Date.now();
    const code = await runBatch(batch, options);
    if (batches.length > 1) {
      log(`run-vitest-files: batch ${index + 1}/${batches.length} (${batch.length} files) exit ${code} in ${Math.round((Date.now() - started) / 1000)}s`);
    }
    if (code !== 0 && firstFailure === 0) firstFailure = code;
  }
  return firstFailure;
}

function refuse(message) {
  console.error(`run-vitest-files: ${message}`);
  process.exit(2);
}

function parseArguments(args) {
  const separator = args.indexOf('--');
  const files = separator < 0 ? args : args.slice(0, separator);
  const options = separator < 0 ? [] : args.slice(separator + 1);
  if (files.length === 0) refuse('give one or more test files; a whole-suite run needs the heavy-window claim.');
  for (const file of files) {
    const path = resolve(root, file);
    if (!/\.test\.[cm]?[jt]sx?$/u.test(path) || !existsSync(path) || !statSync(path).isFile()) {
      refuse(`${file} is not an existing test file (directories and name filters can match the whole suite).`);
    }
  }
  // Options go after --; a bare word there is only allowed as an option's value (for example -t name).
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index] ?? '';
    if (!option.startsWith('-')) refuse(`unexpected ${option} after --: vitest would read it as a file filter.`);
    if (!option.includes('=') && options[index + 1] !== undefined && !options[index + 1]?.startsWith('-')) index += 1;
  }
  return { files, options };
}

async function main() {
  const { files, options } = parseArguments(process.argv.slice(2));
  let batchFiles;
  let heapMb;
  try {
    batchFiles = boundedSetting(process.env.ARCHIMANCY_VITEST_BATCH_FILES, 24, 1, 1_000, 'ARCHIMANCY_VITEST_BATCH_FILES');
    heapMb = boundedSetting(process.env.ARCHIMANCY_TEST_MAX_OLD_SPACE_MB, 8_192, 1_024, 16_384, 'ARCHIMANCY_TEST_MAX_OLD_SPACE_MB');
  } catch (error) {
    refuse(error.message);
  }
  const env = { ...process.env, NODE_OPTIONS: nodeOptionsWithHeap(process.env.NODE_OPTIONS, heapMb) };
  const runBatch = (batch, batchOptions) => new Promise(resolveCode => {
    const child = spawn(join(root, 'node_modules/.bin/vitest'), ['run', ...batch, ...batchOptions], { cwd: root, env, stdio: 'inherit' });
    child.once('error', error => { console.error(`run-vitest-files: ${error.message}`); resolveCode(1); });
    child.once('close', (code, signal) => resolveCode(code ?? (signal ? 1 : 0)));
  });
  process.exit(await runFileBatches({ files, options, batchFiles, runBatch, log: line => console.log(line) }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
