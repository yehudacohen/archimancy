import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { applicationRouteSourceDependencies } from '../src/application-route-source.js';
import { transpileApplicationRouteModuleWithOutcome } from '../src/application-route-source-utilities.js';

const facade = vi.hoisted(() => ({ fail: true, calls: 0, inspected: 0 }));
vi.mock('../src/application-build-tool.js', () => ({
  applicationBuildToolFailurePhase: vi.fn(() => undefined),
  applicationTransformSync: () => {
    facade.calls++;
    if (facade.fail) throw new Proxy({}, { get() { facade.inspected++; throw Error('PRIVATE_EXCEPTION'); } });
    return { code: 'export const visible = 1;' };
  },
}));
// static-import-exception: loaded after this test's mocks and module state are in place.
const phaseFacade = await import('../src/application-build-tool.js');
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true });
  facade.fail = true; facade.calls = 0; facade.inspected = 0;
  vi.mocked(phaseFacade.applicationBuildToolFailurePhase).mockReset().mockReturnValue(undefined);
});
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
async function dependencyFailure(name: string, text: string) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-source-diagnostic-')); roots.push(root);
  const file = join(root, name); await writeFile(file, text, { mode: 0o600 });
  let caught: unknown;
  try {
    applicationRouteSourceDependencies({
      id: 'neutral', method: 'GET', path: '/', handlerSource: '() => visible', handlerSourceKind: 'source',
      handlerSourceLocation: { file, line: 1, column: 1 },
    }, ['visible'], new Set());
  } catch (cause) { caught = cause; }
  expect(caught).toBeInstanceOf(SyntaxError);
  if (!(caught instanceof SyntaxError)) throw Error('NEUTRAL_PARSE_FAILURE_REQUIRED');
  return { file, text, error: caught, diagnostic: Reflect.get(caught, 'diagnostic') };
}

it('distinguishes native TypeScript erasure from unchanged JavaScript without invoking the build tool', () => {
  const text = "import type { Hidden } from './neutral-hidden'; export const visible: number = 1;";
  const ts = transpileApplicationRouteModuleWithOutcome(text, '/neutral/module.ts');
  expect(ts).toMatchObject({ loader: 'ts', transformer: 'node-typescript', outcome: 'complete' });
  expect(ts.source).not.toContain('import type'); expect(ts.source).not.toContain(': number');
  const js = transpileApplicationRouteModuleWithOutcome(text, '/neutral/module.js');
  expect(js).toEqual({ source: text, loader: 'js', transformer: 'javascript', outcome: 'complete' });
  expect(facade.calls).toBe(0);
});

it('retains the original fallback for native transform failure without projecting the exception', () => {
  const text = "import type { Hidden } from './neutral-hidden'; export const visible: = 1;";
  expect(transpileApplicationRouteModuleWithOutcome(text, '/neutral/broken.ts'))
    .toEqual({ source: text, loader: 'ts', transformer: 'node-typescript', outcome: 'fallback' });
  expect(facade.calls).toBe(0);
});

it('does not cache a thrown transform or inspect its private object, then retains the exact-byte success cache', () => {
  const text = 'export const visible = <neutral-diagnostic />;';
  expect(transpileApplicationRouteModuleWithOutcome(text, '/neutral/one.tsx').outcome).toBe('fallback');
  expect(facade.calls).toBe(1); expect(facade.inspected).toBe(0);
  facade.fail = false;
  expect(transpileApplicationRouteModuleWithOutcome(text, '/neutral/one.tsx')).toMatchObject({ outcome: 'complete', source: 'export const visible = 1;' });
  expect(facade.calls).toBe(2);
  expect(transpileApplicationRouteModuleWithOutcome(text, '/neutral/one.tsx').outcome).toBe('complete');
  expect(facade.calls).toBe(2);
});

it('associates a raw TypeScript fallback parse failure using only closed labels/counts and exact-text hashes', async () => {
  const text = "import type { Hidden } from './PRIVATE_DEPENDENCY'; export const visible: = 1;";
  const f = await dependencyFailure('broken.ts', text);
  expect(f.diagnostic).toEqual({
    phase: 'module-intrinsics', loader: 'ts', transformer: 'node-typescript', transformOutcome: 'fallback',
    fileSha256: hash(f.file), sourceSha256: hash(text), transformedSha256: hash(text),
    sourceBytes: Buffer.byteLength(text), transformedBytes: Buffer.byteLength(text),
  });
  expect(Object.isFrozen(f.diagnostic)).toBe(true);
  expect(Reflect.get(f.error, 'code')).toBe('APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED');
  expect(Object.getOwnPropertyDescriptor(f.error, 'routeTransform')?.value).toBe('ts:node-typescript:fallback');
  expect(f.error.message.length).toBeLessThan(512);
  expect(f.error.message).not.toContain(f.file); expect(f.error.message).not.toContain(text);
  expect(f.error.message).not.toContain('PRIVATE_DEPENDENCY');
  expect(Reflect.get(f.error, 'cause')).toBeUndefined(); expect(JSON.stringify(f.error)).toBe('{}');
});

it('distinguishes a JavaScript-labelled source parse failure from a failed transform', async () => {
  const f = await dependencyFailure('wrong-label.js', "import type { Hidden } from './neutral'; const visible = 1;");
  expect(f.diagnostic).toMatchObject({ loader: 'js', transformer: 'javascript', transformOutcome: 'complete' });
  expect(Object.getOwnPropertyDescriptor(f.error, 'routeTransform')?.value).toBe('js:javascript:complete');
  expect(facade.calls).toBe(0);
});

it('keeps the same closed parse association after build-tool failure without reading the thrown object', async () => {
  const f = await dependencyFailure('broken.tsx', 'const visible = <neutral-private />;');
  expect(f.diagnostic).toMatchObject({ loader: 'tsx', transformer: 'esbuild', transformOutcome: 'fallback' });
  expect(Object.getOwnPropertyDescriptor(f.error, 'routeTransform')?.value).toBe('tsx:esbuild:fallback');
  expect(f.error.message).not.toContain('neutral-private'); expect(f.error.message).not.toContain('PRIVATE_EXCEPTION');
  expect(facade.inspected).toBe(0);
});


it('preserves the explicit facade frontier separately from private parse metadata', async () => {
  // Module dependency collection retries this failed transform. The Source facade
  // retains each exact caught identity, so the mock must tag every retry too.
  vi.mocked(phaseFacade.applicationBuildToolFailurePhase).mockReturnValue('module-load');
  const f = await dependencyFailure('frontier.tsx', 'const visible = <neutral-frontier />;');
  expect(Object.getOwnPropertyDescriptor(f.error, 'routeTransform')?.value).toBe('tsx:esbuild:fallback');
  expect(Object.getOwnPropertyDescriptor(f.error, 'routeTransformFailure')?.value).toBe('module-load');
  expect(phaseFacade.applicationBuildToolFailurePhase).toHaveBeenCalledTimes(facade.calls);
  expect(facade.calls).toBeGreaterThan(1);
  expect(f.error.message).not.toContain('module-load');
  expect(JSON.stringify(f.error)).toBe('{}');
});
