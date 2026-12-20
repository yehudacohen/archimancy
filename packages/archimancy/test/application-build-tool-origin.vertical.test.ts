// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, mkdir, rm, writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';

const control = vi.hoisted(() => ({
  mode: 'success' as 'success' | 'module-load' | 'api-shape' | 'transform-call',
  anchors: [] as string[], calls: 0, error: new Error('NEUTRAL_PRIVATE_TOOL_FAILURE'),
}));
vi.mock('node:module', async importOriginal => {
  const original = await importOriginal<typeof import('node:module')>();
  return { ...original, createRequire: (anchor: string | URL) => {
    control.anchors.push(String(anchor));
    if (control.mode === 'module-load') throw control.error;
    return () => control.mode === 'api-shape' ? {} : {
      buildSync: () => ({}),
      transformSync: () => {
        control.calls++;
        if (control.mode === 'transform-call') throw control.error;
        return { code: 'export const visible = 1;' };
      },
    };
  } };
});
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true });
  control.mode = 'success'; control.anchors = []; control.calls = 0;
  control.error = new Error('NEUTRAL_PRIVATE_TOOL_FAILURE'); vi.resetModules();
});

it('does not resolve or load the authoring tool at module import', async () => {
  // static-import-exception: loaded after this test's mocks and module state are in place.
  await import('../src/application-build-tool.js');
  expect(control.anchors).toEqual([]); expect(control.calls).toBe(0);
});

it('uses the owning package public entry for its lazy tool require, not the relocated module URL', async () => {
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const tool = await import('../src/application-build-tool.js');
  expect(tool.applicationTransformSync('const visible = <neutral />;', { loader: 'tsx' }).code)
    .toBe('export const visible = 1;');
  expect(control.anchors).toHaveLength(1);
  expect(control.anchors[0]).toBe(import.meta.resolve('@archimancy/archimancy'));
  expect(control.anchors[0]).not.toBe(import.meta.url);
  expect(control.calls).toBe(1);
});

it.each(['module-load', 'api-shape', 'transform-call'] as const)(
  'preserves original Source fallback and exposes only the genuine %s facade frontier',
  async phase => {
    control.mode = phase;
    // static-import-exception: loaded after this test's mocks and module state are in place.
    const utilities = await import('../src/application-route-source-utilities.js');
    const source = `export const visible = <neutral-${phase} />;`;
    const value = utilities.transpileApplicationRouteModuleWithOutcome(source, '/neutral/only.tsx');
    expect(value).toEqual({ source, loader: 'tsx', transformer: 'esbuild', outcome: 'fallback', failurePhase: phase });
    expect(JSON.stringify({ phase: value.failurePhase })).not.toContain('NEUTRAL_PRIVATE');
  },
);

it('a copied or proxy tool exception cannot acquire a Source phase from matching fields', async () => {
  control.mode = 'transform-call';
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const tool = await import('../src/application-build-tool.js');
  let caught: unknown;
  try { tool.applicationTransformSync('neutral', { loader: 'tsx' }); } catch (cause) { caught = cause; }
  expect(caught).toBe(control.error);
  expect(tool.applicationBuildToolFailurePhase(caught)).toBe('transform-call');
  expect(tool.applicationBuildToolFailurePhase({ phase: 'transform-call' })).toBeUndefined();
  let reads = 0;
  expect(tool.applicationBuildToolFailurePhase(new Proxy(control.error, { get() { reads++; throw Error('NEUTRAL_PROXY'); } }))).toBeUndefined();
  expect(reads).toBe(0);
});

it('reproduces temporary-bundle versus owning-package Node resolution using neutral metadata only', async () => {
  const { createRequire } = await vi.importActual<typeof import('node:module')>('node:module');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-authoring-tool-origin-'))); roots.push(root);
  const owner = join(root, 'node_modules', '@archimancy', 'archimancy');
  const nested = join(owner, 'node_modules', 'esbuild');
  await mkdir(join(owner, 'dist'), { recursive: true }); await mkdir(nested, { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'neutral-root', type: 'module' }));
  await writeFile(join(owner, 'package.json'), JSON.stringify({ name: '@archimancy/archimancy', type: 'module',
    exports: { '.': { import: './dist/index.js', default: './dist/index.js' } }, dependencies: { esbuild: '0.0.0' } }));
  await writeFile(join(owner, 'dist/index.js'), '// neutral resolution marker, never evaluated\n');
  await writeFile(join(nested, 'package.json'), JSON.stringify({ name: 'esbuild', version: '0.0.0', main: 'index.js' }));
  await writeFile(join(nested, 'index.js'), '// neutral resolution marker, never evaluated\n');
  const temporary = createRequire(join(root, '.archimancy-tmp/discovery/bundle.mjs'));
  let absentCode: unknown;
  try { temporary.resolve('esbuild'); }
  catch (cause) { if (cause && typeof cause === 'object') absentCode = Object.getOwnPropertyDescriptor(cause, 'code')?.value; }
  expect(absentCode).toBe('MODULE_NOT_FOUND');
  const self = temporary.resolve('@archimancy/archimancy');
  expect(createRequire(self).resolve('esbuild')).toBe(join(nested, 'index.js'));
  // A root-level same-name package must not replace the owner's dependency.
  await mkdir(join(root, 'node_modules/esbuild'), { recursive: true });
  await writeFile(join(root, 'node_modules/esbuild/package.json'), JSON.stringify({ name: 'esbuild', main: 'index.js' }));
  await writeFile(join(root, 'node_modules/esbuild/index.js'), '// unrelated root marker, never evaluated\n');
  expect(temporary.resolve('esbuild')).toBe(join(root, 'node_modules/esbuild/index.js'));
  expect(createRequire(self).resolve('esbuild')).toBe(join(nested, 'index.js'));
});
