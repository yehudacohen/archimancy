import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import { stop } from 'esbuild';
afterAll(() => stop());
import { snapshotGeneratedRuntimeModuleMembers } from '../src/pipeline/local-runtime-module-members.js';
import { snapshotLocalRuntimePreflightInput, localRuntimePreflightBinding } from '../src/pipeline/local-runtime-preflight-process.js';
import { prepareNativeRuntimePreflightBatches } from '../src/pipeline/local-runtime-preflight-plan.js';
import { assertLocalRuntimeEntrypointInParser } from '../src/pipeline/local-runtime-preflight-core.js';

const digest = (text: string) => 'sha256:' + createHash('sha256').update(text).digest('hex');
const base = { workload: 'reactive:neutral-query', source: '/neutral/runtime.mjs', digest: digest('neutral'),
  importRoot: '/neutral', allowedModuleFiles: ['/neutral/runtime.mjs', '/neutral/shared.mjs'] };

it('binds the exact immutable module table through the real request/planner round trip', () => {
  const list = [...base.allowedModuleFiles], input = { ...base, allowedModuleFiles: list };
  const copied = snapshotLocalRuntimePreflightInput(input), plan = prepareNativeRuntimePreflightBatches([input]);
  const binding = localRuntimePreflightBinding(input);
  list[1] = '/neutral/changed.mjs';
  expect(copied.allowedModuleFiles).toEqual(base.allowedModuleFiles);
  expect(plan[0]?.inputs[0]).toEqual(copied);
  expect(Object.isFrozen(copied.allowedModuleFiles)).toBe(true);
  expect(localRuntimePreflightBinding(copied)).toBe(binding);
  expect(localRuntimePreflightBinding(input)).not.toBe(binding);
});

it('refuses proxies, getters, duplicates, outside members and bypass modes before parser selection', () => {
  const trap = vi.fn(), getter = vi.fn();
  const accessor = Object.defineProperty([...base.allowedModuleFiles], '1', { enumerable: true, get: getter });
  const revoked = Proxy.revocable([...base.allowedModuleFiles], {}); revoked.revoke();
  const bad: unknown[] = [revoked.proxy, new Proxy([], { getPrototypeOf: trap, ownKeys: trap }), accessor,
    ['/neutral/runtime.mjs', '/neutral/runtime.mjs'], ['/neutral/runtime.mjs', '/foreign/chunk.mjs'],
    ['/neutral/runtime.mjs', '/neutral/../foreign.mjs'], ['/neutral/runtime.mjs', '/neutral/chunk.cjs'],
    ['/neutral/shared.mjs'], [], Array(2), Object.assign([...base.allowedModuleFiles], { extra: true }),
    Array.from({ length: 1023 }, (_, index) => '/neutral/' + index + '.mjs')];
  for (const allowedModuleFiles of bad) {
    expect(snapshotGeneratedRuntimeModuleMembers(allowedModuleFiles, base.importRoot, base.source)).toBeUndefined();
    expect(() => snapshotLocalRuntimePreflightInput({ ...base, allowedModuleFiles })).toThrow('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
    expect(() => prepareNativeRuntimePreflightBatches([{ ...base, allowedModuleFiles }])).toThrow('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  }
  for (const extra of [{ validation: 'syntax-and-bytes' }, { validation: 'bytes-only' }, { moduleFormat: 'commonjs' },
    { allowedExternalFiles: [] }, { importRoot: '/neutral/..' }]) {
    expect(() => snapshotLocalRuntimePreflightInput({ ...base, ...extra })).toThrow('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  }
  expect(getter).not.toHaveBeenCalled(); expect(trap).not.toHaveBeenCalled();
});

it('resolves genuine relative ESM and builtins without evaluating either module', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-module-preflight-')));
  const source = join(root, 'runtime.mjs'), shared = join(root, 'shared.mjs');
  const entry = "import { value } from './shared.mjs'; import { createHash } from 'node:crypto'; throw Error('NEVER_EVALUATE_ENTRY'); export { value, createHash };\n";
  const dependency = "throw Error('NEVER_EVALUATE_DEPENDENCY'); export const value = 1;\n";
  try {
    await writeFile(source, entry); await writeFile(shared, dependency);
    const common = { workload: base.workload, importRoot: root, allowedModuleFiles: [source, shared] };
    await expect(assertLocalRuntimeEntrypointInParser({ ...common, source, digest: digest(entry) })).resolves.toBeUndefined();
    await expect(assertLocalRuntimeEntrypointInParser({ ...common, source: shared, digest: digest(dependency) })).resolves.toBeUndefined();
    const reusable = { ...common, source, digest: digest(entry), expectedBytes: Buffer.byteLength(entry) };
    await expect(assertLocalRuntimeEntrypointInParser(reusable)).resolves.toBeUndefined();
    await rm(shared);
    await expect(assertLocalRuntimeEntrypointInParser(reusable, undefined, true))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED');
    await writeFile(shared, dependency);
    // Mere presence under the approved root is insufficient membership.
    await expect(assertLocalRuntimeEntrypointInParser({ ...common, allowedModuleFiles: [source], source, digest: digest(entry) }))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED');
    await writeFile(shared, "import './undeclared.mjs'; export const value = 1;\n");
    await writeFile(join(root, 'undeclared.mjs'), "throw Error('NEVER_EVALUATE_UNDECLARED');\n");
    await expect(assertLocalRuntimeEntrypointInParser({ ...common, source: shared,
      digest: digest("import './undeclared.mjs'; export const value = 1;\n") }))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED');
    await expect(assertLocalRuntimeEntrypointInParser({ ...common, source: shared, digest: digest(dependency) }))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('reuses an ordinary entrypoint syntax check while repeating import resolution', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-retained-syntax-')));
  const source = join(root, 'runtime.mjs'), target = join(root, 'dependency.mjs');
  const text = "export { value } from './dependency.mjs';\n";
  const input = { workload: base.workload, source, digest: digest(text) };
  try {
    await writeFile(source, text);
    await writeFile(target, 'export const value = 1;\n');
    const timing = { bytesMs: 0, lexicalMs: 0, importsMs: 0 };
    await assertLocalRuntimeEntrypointInParser(input, timing, true);
    expect(timing.lexicalMs).toBe(0);
    expect(timing.importsMs).toBeGreaterThan(0);
    await rm(target);
    await expect(assertLocalRuntimeEntrypointInParser(input, undefined, true))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED');
    await writeFile(source, 'export const value = 2;\n');
    await expect(assertLocalRuntimeEntrypointInParser(input, undefined, true))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('resolves a shared chunk of a module table whose root is spelled through an ancestor alias', async () => {
  const real = await realpath(await mkdtemp(join(tmpdir(), 'neutral-module-alias-real-')));
  const alias = join(await realpath(await mkdtemp(join(tmpdir(), 'neutral-module-alias-'))), 'family');
  const entry = "import { value } from '../shared/chunk.mjs'; export { value };\n", chunk = 'export const value = 1;\n';
  try {
    await symlink(real, alias); await mkdir(join(real, 'entry')); await mkdir(join(real, 'shared'));
    await writeFile(join(real, 'entry/runtime.mjs'), entry); await writeFile(join(real, 'shared/chunk.mjs'), chunk);
    const source = join(alias, 'entry/runtime.mjs'), shared = join(alias, 'shared/chunk.mjs');
    const common = { workload: base.workload, importRoot: alias, allowedModuleFiles: [source, shared] };
    await expect(assertLocalRuntimeEntrypointInParser({ ...common, source, digest: digest(entry) })).resolves.toBeUndefined();
    // A link inside the root is still refused.
    await symlink(join(real, 'shared/chunk.mjs'), join(real, 'shared/linked.mjs'));
    const linked = "import { value } from '../shared/linked.mjs'; export { value };\n";
    await writeFile(join(real, 'entry/runtime.mjs'), linked);
    await expect(assertLocalRuntimeEntrypointInParser({ ...common, allowedModuleFiles: [source, join(alias, 'shared/linked.mjs')], source, digest: digest(linked) }))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED');
  } finally { await rm(real, { recursive: true, force: true }); await rm(join(alias, '..'), { recursive: true, force: true }); }
});
