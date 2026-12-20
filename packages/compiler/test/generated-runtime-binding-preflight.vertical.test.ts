import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { transform } from 'esbuild';
import { expect, it } from 'vitest';
import { assertGeneratedRuntimeBindingsClosed } from '../src/pipeline/generated-runtime-binding-preflight.js';
import { assertLocalRuntimeEntrypointInParser } from '../src/pipeline/local-runtime-preflight-core.js';
import { runIsolatedLocalRuntimePreflight } from '../src/pipeline/local-runtime-preflight-process.js';

it.each([
  'await waitForHatchetWorkerRegistration(client, options);',
  'async function start() { await waitForHatchetWorkerRegistration(client, options); }',
  'const alias = waitForHatchetWorkerRegistration; alias(client, options);',
  'await waitForHatchetWorkerRegistra\\u0074ion(client, options);',
])('refuses an unbound generated startup binding without evaluating it: %s', async source => {
  await expect(assertGeneratedRuntimeBindingsClosed(source)).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING');
  const minified = await transform(source, { loader: 'js', target: 'node22', minify: true });
  await expect(assertGeneratedRuntimeBindingsClosed(minified.code)).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING');
});
it.each([
  "import { waitForHatchetWorkerRegistration } from '@archimancy/runtime-hatchet'; await waitForHatchetWorkerRegistration(client, options);",
  'function waitForHatchetWorkerRegistration() {} waitForHatchetWorkerRegistration();',
  'function start(waitForHatchetWorkerRegistration) { return waitForHatchetWorkerRegistration(); }',
  'const text = "waitForHatchetWorkerRegistration(client, options)";',
  'const object = { waitForHatchetWorkerRegistration() {} }; object.waitForHatchetWorkerRegistration();',
])('preserves genuine bindings and non-reference text: %s', async source => {
  await expect(assertGeneratedRuntimeBindingsClosed(source)).resolves.toBeUndefined();
});
it('rejects a type-only import as an executable binding', async () => {
  await expect(assertGeneratedRuntimeBindingsClosed("import type { waitForHatchetWorkerRegistration } from '@archimancy/runtime-hatchet'; await waitForHatchetWorkerRegistration(client, options);", 'ts'))
    .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING');
});
it('native parser refuses a minified unbound worker reference before import resolution or execution', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-unbound-worker-')));
  try {
    const source = join(root, 'worker.mjs'), bytes = 'globalThis.__neutralBindingExecuted = true; await waitForHatchetWorkerRegistration(client, options);';
    await writeFile(source, bytes, { mode: 0o600 });
    await expect(assertLocalRuntimeEntrypointInParser({ workload: 'neutral-worker', source,
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') })).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING');
    expect(Object.hasOwn(globalThis, '__neutralBindingExecuted')).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('carries the unbound-binding refusal through the real isolated parser protocol', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-unbound-parser-')));
  try {
    const source = join(root, 'worker.mjs'), bytes = 'await waitForHatchetWorkerRegistration(client, options);';
    await writeFile(source, bytes, { mode: 0o600 });
    await expect(runIsolatedLocalRuntimePreflight({ workload: 'neutral-no-caller-worker', source,
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') }, { heapMiB: 384, timeoutMs: 10000 }))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING');
  } finally { await rm(root, { recursive: true, force: true }); }
});


it.each([
  { label: 'captured ESM', moduleFormat: 'esm' as const, validation: 'syntax-and-bytes' as const },
  { label: 'generated CommonJS', moduleFormat: 'commonjs' as const, validation: undefined },
  { label: 'captured CommonJS', moduleFormat: 'commonjs' as const, validation: 'syntax-and-bytes' as const },
])('refuses a missing supplier startup binding in $label without executing captured code', async ({ moduleFormat, validation }) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-captured-worker-')));
  try {
    const source = join(root, moduleFormat === 'commonjs' ? 'worker.cjs' : 'worker.mjs');
    const bytes = 'globalThis.__neutralCapturedWorkerExecuted = true; function start() { return waitForHatchetWorkerRegistration(client, options); } start();';
    await writeFile(source, bytes, { mode: 0o600 });
    await expect(assertLocalRuntimeEntrypointInParser({ workload: 'neutral-captured-worker', source, moduleFormat, ...(validation ? { validation } : {}),
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') })).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING');
    expect(Object.hasOwn(globalThis, '__neutralCapturedWorkerExecuted')).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('preserves a real local binding in captured CommonJS', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-bound-captured-worker-')));
  try {
    const source = join(root, 'worker.cjs');
    const bytes = 'const waitForHatchetWorkerRegistration = () => module.exports; function start() { return waitForHatchetWorkerRegistration(); }';
    await writeFile(source, bytes, { mode: 0o600 });
    await expect(assertLocalRuntimeEntrypointInParser({ workload: 'neutral-captured-worker', source, moduleFormat: 'commonjs', validation: 'syntax-and-bytes',
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') })).resolves.toBeUndefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});
