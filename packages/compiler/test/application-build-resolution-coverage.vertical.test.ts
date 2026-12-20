// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Actual coverage and replay source with inert owned-SDK seams only.
import type { BuildOptions, Metafile } from 'esbuild';
import { beforeEach, expect, it, vi } from 'vitest';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
import { observeApplicationBuildMetafileResolutions, observeApplicationBuildResolutionCoverage, sameApplicationBuildResolutionReplay } from '../internal/application-build-resolution-coverage.js';
import { applicationBuildResolutionWire } from '../internal/application-build-resolution-wire.js';

const state = vi.hoisted(() => ({
  port: {}, creates: 0, resolves: 0, disposes: 0,
  beforeCreate: undefined as undefined | (() => void),
  changeEffects: false,
}));
vi.mock('../src/bundling/compiler-owned-api-port.js', () => ({ currentCompilerOwnedApiPort: () => state.port }));
vi.mock('../src/bundling/compiler-esbuild-api.js', () => ({ context: async (options: BuildOptions) => {
  state.creates++; state.beforeCreate?.();
  expect(options.stdin?.contents).toBe(''); expect(options.write).toBe(false);
  const callbacks: (() => unknown)[] = [];
  let running = false;
  const build = {
    onStart(callback: () => unknown) { callbacks.push(callback); },
    async resolve(specifier: string) {
      expect(running).toBe(true); state.resolves++;
      const shared = { namespace: 'file', suffix: '', external: false, sideEffects: true, errors: [], warnings: [] };
      if (specifier === '/neutral/app.ts') return { ...shared, path: specifier };
      if (specifier === 'node:crypto') return { ...shared, path: specifier, namespace: '', external: true, sideEffects: false };
      if (specifier === 'neutral-package') return { ...shared, path: '/neutral/vendor.js', sideEffects: !state.changeEffects };
      throw Error('NEUTRAL_UNEXPECTED_RESOLUTION');
    },
  };
  for (const plugin of options.plugins ?? []) await Reflect.apply(plugin.setup, undefined, [build]);
  return {
    async rebuild() {
      running = true;
      try { for (const callback of callbacks) await callback(); return { errors: [], warnings: [] }; }
      finally { running = false; }
    },
    async dispose() { expect(running).toBe(false); state.disposes++; },
  };
} }));

import { reproveApplicationBuildResolutions } from '../internal/application-build-resolution-replay.js';

const options = { absWorkingDir: '/neutral', bundle: true };
beforeEach(() => Object.assign(state, { creates: 0, resolves: 0, disposes: 0, beforeCreate: undefined, changeEffects: false }));
function fixture() {
  const entrypoint = '/neutral/app.ts', workingDirectory = '/neutral', session = new ArtifactWitnessSession();
  const metafile: Metafile = {
    inputs: {
      'app.ts': { bytes: 1, imports: [
        { path: 'vendor.js', kind: 'import-statement', original: 'neutral-package' },
        { path: 'node:crypto', kind: 'import-statement', external: true },
      ] },
      'vendor.js': { bytes: 1, imports: [] },
    },
    outputs: { 'app.mjs': { bytes: 1, entryPoint: 'app.ts', inputs: {}, imports: [], exports: [] } },
  };
  const file = { namespace: 'file', suffix: '', external: false, sideEffects: true };
  const entry = applicationBuildResolutionWire({ specifier: entrypoint, importer: '', resolveDir: workingDirectory, kind: 'entry-point' }, { ...file, path: entrypoint });
  const query = { importer: entrypoint, resolveDir: workingDirectory, kind: 'import-statement' };
  const vendor = applicationBuildResolutionWire({ ...query, specifier: 'neutral-package' }, { ...file, path: '/neutral/vendor.js' });
  const builtin = applicationBuildResolutionWire({ ...query, specifier: 'node:crypto' }, { ...file, path: 'node:crypto', namespace: '', external: true, sideEffects: false });
  for (const row of [entry, vendor, builtin]) session.resolution(row.query, row.outcome);
  return { metafile, entry, vendor, builtin, input: { entrypoint, workingDirectory, metafile, witness: session.snapshot() } };
}

it('joins a fresh resolver operation only after complete entry, local-import and builtin coverage', async () => {
  const { input } = fixture(), fresh = new ArtifactWitnessSession();
  expect(await reproveApplicationBuildResolutions(options, input, fresh)).toBe(true);
  expect([state.creates, state.resolves, state.disposes]).toEqual([1, 3, 1]);
  expect(fresh.snapshot().resolutions).toEqual(input.witness.resolutions);
  expect(fresh.snapshot().ineligible).toEqual([]);
});

it.each(['missing-row', 'extra-row', 'unknown-external', 'missing-specifier', 'attribute', 'alias', 'entrypoint'] as const)(
  'refuses %s before opening a fresh resolver', async failure => {
    const { input, metafile, entry, builtin } = fixture(), sdkInput = metafile.inputs['app.ts'];
    const importRow = sdkInput?.imports[0], output = metafile.outputs['app.mjs'];
    if (!sdkInput || !importRow || !output) throw Error('NEUTRAL_METADATA_REQUIRED');
    let witness = input.witness;
    if (failure === 'missing-row') witness = { ...witness, resolutions: [entry, builtin] };
    if (failure === 'extra-row') {
      const extra = applicationBuildResolutionWire({ specifier: 'extra', importer: '/neutral/vendor.js', resolveDir: '/neutral', kind: 'import-statement' },
        { path: '/neutral/app.ts', namespace: 'file', suffix: '', external: false, sideEffects: true });
      witness = { ...witness, resolutions: [...witness.resolutions, extra] };
    }
    if (failure === 'unknown-external') sdkInput.imports.push({ path: 'neutral-unproved-external', kind: 'import-statement', external: true });
    if (failure === 'missing-specifier') delete importRow.original;
    if (failure === 'attribute') importRow.with = { type: 'json' };
    if (failure === 'alias') metafile.inputs['/neutral/app.ts'] = sdkInput;
    if (failure === 'entrypoint') output.entryPoint = 'other.ts';
    const fresh = new ArtifactWitnessSession();
    expect(await reproveApplicationBuildResolutions(options, { ...input, witness }, fresh)).toBe(false);
    expect(fresh.snapshot().ineligible).toEqual(['resolution-unclosed']);
    expect([state.creates, state.resolves]).toEqual([0, 0]);
  },
);

it('records an exact runtime marker as metadata while ordinary resolver closure still refuses it', async () => {
  const { input, metafile } = fixture();
  const imports = metafile.inputs['app.ts']?.imports;
  if (!imports) throw Error('NEUTRAL_METADATA_REQUIRED');
  imports.push({ path: '<runtime>', kind: 'import-statement', external: true });
  const observed = observeApplicationBuildMetafileResolutions(input);
  expect(observed?.runtimeMarkers).toEqual(['/neutral/app.ts']);
  expect(observed?.paths.map(row => row.query.specifier)).toEqual(['/neutral/app.ts', 'neutral-package', 'node:crypto']);
  expect(await reproveApplicationBuildResolutions(options, input, new ArtifactWitnessSession())).toBe(false);
  expect(state.creates).toBe(0);
  imports.push({ path: '<runtime>', original: 'neutral-package', kind: 'import-statement', external: true });
  expect(observeApplicationBuildMetafileResolutions(input)).toBeUndefined();
});

it('refuses changed side-effect policy even though the resolved path is identical', async () => {
  const { input } = fixture(), fresh = new ArtifactWitnessSession();
  state.changeEffects = true;
  expect(await reproveApplicationBuildResolutions(options, input, fresh)).toBe(false);
  expect(state.disposes).toBe(1);
  expect(fresh.snapshot().ineligible).toEqual(['resolution-changed']);
});

it('does not let a copied token or mutation during replay change its consumed comparison', async () => {
  const { input, metafile } = fixture(), fresh = new ArtifactWitnessSession();
  const coverage = observeApplicationBuildResolutionCoverage(input);
  if (!coverage) throw Error('NEUTRAL_COVERAGE_REQUIRED');
  expect(sameApplicationBuildResolutionReplay({ ...coverage }, input.witness.resolutions)).toBe(false);
  state.beforeCreate = () => {
    const target = metafile.inputs['app.ts']; if (!target) throw Error('NEUTRAL_TARGET_REQUIRED');
    target.imports.length = 0;
  };
  expect(await reproveApplicationBuildResolutions(options, input, fresh)).toBe(true);
  expect(state.resolves).toBe(3);
});


it('keeps the original and fresh resolution sessions separate', async () => {
  const { input, entry } = fixture(), prior = new ArtifactWitnessSession();
  prior.resolution(entry.query, entry.outcome);
  expect(await reproveApplicationBuildResolutions(options, input, prior)).toBe(false);
  expect(prior.snapshot().ineligible).toEqual(['resolution-unclosed']);
  expect(state.creates).toBe(0);
});

it('does not promote a matching replay when the fresh witness cannot retain all rows', async () => {
  const { input } = fixture(), bounded = new ArtifactWitnessSession({ maximumWitnesses: 2, maximumReadBytes: 1024 });
  expect(await reproveApplicationBuildResolutions(options, input, bounded)).toBe(false);
  expect(bounded.snapshot().ineligible).toEqual(['resolution-unclosed', 'witness-bound']);
  expect(state.disposes).toBe(1);
});
