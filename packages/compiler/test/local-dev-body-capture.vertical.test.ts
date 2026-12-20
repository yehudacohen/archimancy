// Source/filesystem only: real maintained dependency resolver, no module import,
// graph evaluation, esbuild service, native parser or application process.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inspectApplicationCallbackDependencyPreparation } from '@archimancy/archimancy/provider-extension-runtime';
import type { ApplicationSerializedCallbackContract } from '@archimancy/core';
import { expect, it } from 'vitest';
import { createLocalDevModuleBodyTracker } from '../src/pipeline/local-dev-body-source-tracker.js';
import { prepareLocalDevBodyCapture } from '../src/pipeline/local-dev-body-capture.js';

async function fixture(body: string, declarations = '',
  preparationInput?: NonNullable<ApplicationSerializedCallbackContract['dependencies']>['preparationInput']) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-dev-body-capture-')), file = join(root, 'application.ts');
  const callback = `async (input: { value: number }) => { ${body} }`;
  const source = declarations + '\nexport const query = register(' + callback + ');';
  const prefix = source.slice(0, source.indexOf(callback)).split('\n');
  const position = { line: prefix.length, column: (prefix.at(-1)?.length ?? 0) + 1 };
  await writeFile(file, source);
  const tracker = createLocalDevModuleBodyTracker({ sourceName: file, source, callbacks: [position] });
  if (tracker.kind !== 'captured') throw new Error('NEUTRAL_BASELINE_REFUSED');
  // Captured graph source is JS after the existing instrumentation transpile.
  const capturedSource = callback.replace(': { value: number }', '');
  const prepared = inspectApplicationCallbackDependencyPreparation(capturedSource, file, preparationInput);
  if (prepared.kind === 'unresolved') throw new Error('NEUTRAL_CAPTURE_UNRESOLVED');
  const dependencies = prepared.kind === 'resolved' ? prepared.dependencies : undefined;
  const captured: ApplicationSerializedCallbackContract = { source: capturedSource, location: { file, ...position }, ...(dependencies ? { dependencies } : {}) };
  return { root, file, source, callback, captured, async change(before: string, after: string) {
    const next = source.replace(before, after); await writeFile(file, next);
    const candidate = tracker.inspect(next); if (candidate.kind !== 'body-candidate') throw new Error('NEUTRAL_BODY_REFUSED');
    return candidate;
  }, close: () => rm(root, { recursive: true, force: true }) };
}
it('prepares a typed response-changing body against its captured baseline without evaluation', async () => {
  const f = await fixture('return input.value + 1;', 'throw Error("MUST_NOT_EVALUATE");');
  try {
    const candidate = await f.change('+ 1', '+ 2'), result = prepareLocalDevBodyCapture(candidate, f.captured);
    expect(result).toMatchObject({ kind: 'capture-candidate', baselineSourceDigest: candidate.baselineSourceDigest,
      nextSourceDigest: candidate.nextSourceDigest, remainingChecks: ['capture-closure', 'affected-artifact-closure', 'selected-envelope', 'source-currentness', 'module-resolution'] });
    if (result.kind !== 'capture-candidate') throw new Error('NEUTRAL_CAPTURE_REFUSED');
    expect(result.source).toContain('input.value + 2'); expect(result.source).not.toContain('value: number');
    expect(result.dependencies).toBeUndefined(); expect(Object.isFrozen(result)).toBe(true);
    expect(result).not.toHaveProperty('graph'); expect(result).not.toHaveProperty('authority'); expect(result).not.toHaveProperty('eligible');
  } finally { await f.close(); }
});

it('keeps original injected context while changing only a body with unchanged helper materialization', async () => {
  const context = { bindingNames: ['selected'], providerNodeIds: ['provider.neutral'] };
  const f = await fixture('return helper(input.value) + selected.value;',
    'throw Error("MUST_NOT_EVALUATE"); const selected = registrationMustNotRun(); function helper(value: number) { return value + 10; }', context);
  try {
    const candidate = await f.change('helper(input.value) + selected.value;',
      'helper(input.value) + selected.value + 1;');
    const result = prepareLocalDevBodyCapture(candidate, f.captured);
    expect(result.kind).toBe('capture-candidate');
    if (result.kind !== 'capture-candidate') throw new Error('NEUTRAL_BOUND_CAPTURE_REFUSED');
    expect(result.dependencies?.source).toBe(f.captured.dependencies?.source);
    expect(result.dependencies?.analysisSource).toBe(f.captured.dependencies?.analysisSource);
    expect(result.dependencies?.preparationInput).toEqual(context);
    expect(result.dependencies?.source).not.toContain('registrationMustNotRun');
    expect(result.dependencies?.preparationKey).not.toBe(f.captured.dependencies?.preparationKey);
    expect(result).not.toHaveProperty('authority');
    if (!f.captured.dependencies) throw new Error('NEUTRAL_BOUND_DEPENDENCIES_REQUIRED');
    // Deliberately malformed own-property input, preserving the original
    // runtime inverse without claiming it satisfies exactOptionalPropertyTypes.
    const missingPreparation = { ...f.captured.dependencies };
    expect(Reflect.set(missingPreparation, 'preparationInput', undefined)).toBe(true);
    expect(prepareLocalDevBodyCapture(candidate, { ...f.captured, dependencies: missingPreparation }))
      .toEqual({ kind: 'checkpoint-required', reason: 'capture-unresolved' });
  } finally { await f.close(); }
});

it.each(['unknown', 'captured-but-unused'] as const)('does not grant a new %s binding through a body edit', async kind => {
  const context = { bindingNames: kind === 'unknown' ? ['selected'] : ['selected', 'other'], providerNodeIds: ['provider.neutral'] };
  const f = await fixture('return helper(input.value) + selected.value;',
    'function helper(value: number) { return value + 10; }', context);
  try {
    const result = prepareLocalDevBodyCapture(await f.change('helper(input.value) + selected.value;',
      'helper(input.value) + selected.value + other.value;'), f.captured);
    expect(result).toEqual({ kind: 'checkpoint-required', reason: kind === 'unknown' ? 'capture-unresolved' : 'capture-scope' });
  } finally { await f.close(); }
});
it('reuses unchanged authored helpers while allowing the pure whole-module preparation key to change', async () => {
  const f = await fixture('return helper(input.value);', 'function helper(value: number) { return value + 10; }');
  try {
    const result = prepareLocalDevBodyCapture(await f.change('helper(input.value);', 'helper(input.value) + 1;'), f.captured);
    expect(result.kind).toBe('capture-candidate');
    if (result.kind !== 'capture-candidate') throw new Error('NEUTRAL_CAPTURE_REFUSED');
    expect(result.dependencies?.source).toBe(f.captured.dependencies?.source);
    expect(result.dependencies?.preparationKey).not.toBe(f.captured.dependencies?.preparationKey);
    expect(await readFile(f.file, 'utf8')).toContain('helper(input.value) + 1;');
  } finally { await f.close(); }
});
it('requires a checkpoint for a newly used helper instead of broadening the captured closure', async () => {
  const f = await fixture('return helper(input.value);', 'function helper(value: number) { return value + 10; } function other(value: number) { return value * 2; }');
  try { expect(prepareLocalDevBodyCapture(await f.change('return helper(input.value);', 'return other(input.value);'), f.captured))
    .toEqual({ kind: 'checkpoint-required', reason: 'capture-changed' }); }
  finally { await f.close(); }
});
it('refuses unresolved free identifiers before emitting a factory or minting any receipt', async () => {
  const f = await fixture('return input.value;');
  try { expect(prepareLocalDevBodyCapture(await f.change('return input.value;', 'return missing(input.value);'), f.captured))
    .toEqual({ kind: 'checkpoint-required', reason: 'capture-unresolved' }); }
  finally { await f.close(); }
});
it('does not accept a different captured body, missing location or unresolved baseline', async () => {
  const f = await fixture('return input.value;');
  try {
    const candidate = await f.change('return input.value;', 'return input.value + 2;');
    for (const captured of [{ ...f.captured, source: 'async (input) => 0' }, { source: f.captured.source },
      { ...f.captured, unresolved: ['missing'] }, { ...f.captured, location: { file: f.file, line: 999, column: 1 } }]) {
      expect(prepareLocalDevBodyCapture(candidate, captured)).toEqual({ kind: 'checkpoint-required', reason: 'callback-provenance' });
    }
  } finally { await f.close(); }
});

it('refuses a scope escape even when dependency materialization flattened its declaration', async () => {
  const f = await fixture('return input.value;');
  try {
    const result = prepareLocalDevBodyCapture(await f.change('return input.value;', 'if (false) { const hidden = 1; } return hidden;'), f.captured);
    expect(result).toEqual({ kind: 'checkpoint-required', reason: 'capture-scope' });
  } finally { await f.close(); }
});

it('keeps syntax candidates nominal and bound to the authored module, even for identical callback bytes', async () => {
  const f = await fixture('return input.value;');
  try {
    const candidate = await f.change('return input.value;', 'return input.value + 2;');
    expect(prepareLocalDevBodyCapture({ ...candidate }, f.captured)).toEqual({ kind: 'checkpoint-required', reason: 'callback-provenance' });
    expect(prepareLocalDevBodyCapture(candidate, { ...f.captured, location: { file: f.file + '.other', ...candidate.position } }))
      .toEqual({ kind: 'checkpoint-required', reason: 'callback-provenance' });
    expect(prepareLocalDevBodyCapture(candidate, f.captured).kind).toBe('capture-candidate');
  } finally { await f.close(); }
});
