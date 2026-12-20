// Source/filesystem only. A TypeScript whose transpile emits a "use strict" prologue (TypeScript 6 does
// by default) must capture the same body as one that does not; no module import or evaluation.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ApplicationSerializedCallbackContract } from '@archimancy/core';
import { expect, it, vi } from 'vitest';
import { prepareLocalDevBodyCapture } from '../src/pipeline/local-dev-body-capture.js';
import { createLocalDevModuleBodyTracker } from '../src/pipeline/local-dev-body-source-tracker.js';

// vi.mock is hoisted above the static imports, so both modules load the strict transpile.
vi.mock('typescript', async original => {
  const actual = (await original<{ default: typeof import('typescript') }>()).default;
  const transpileModule: typeof actual.transpileModule = (input, options) => actual.transpileModule(input,
    { ...options, compilerOptions: { ...options.compilerOptions, alwaysStrict: true } });
  const strict = { ...actual, transpileModule };
  return { ...strict, default: strict };
});


it('captures a body when the transpile emits a strict-mode prologue', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-dev-body-strict-')), file = join(root, 'application.js');
  try {
    const callback = 'async function readValue(input) {\n  return input.value + 1;\n}';
    const source = 'throw Error("MUST_NOT_EVALUATE");\nexport const query = register(' + callback + ');';
    const prefix = source.slice(0, source.indexOf(callback)).split('\n');
    const position = { line: prefix.length, column: (prefix.at(-1)?.length ?? 0) + 1 };
    await writeFile(file, source);
    const tracker = createLocalDevModuleBodyTracker({ sourceName: file, source, callbacks: [position] });
    if (tracker.kind !== 'captured') throw new Error('NEUTRAL_BASELINE_REFUSED');
    const candidate = tracker.inspect(source.replace('+ 1', '+ 2'));
    if (candidate.kind !== 'body-candidate') throw new Error('NEUTRAL_BODY_REFUSED');
    const captured: ApplicationSerializedCallbackContract = { source: callback, location: { file, ...position } };
    const result = prepareLocalDevBodyCapture(candidate, captured);
    expect(result.kind).toBe('capture-candidate');
    if (result.kind !== 'capture-candidate') throw new Error('NEUTRAL_CAPTURE_REFUSED');
    expect(result.source).toContain('input.value + 2');
    expect(result.source).not.toContain('use strict');
  } finally { await rm(root, { recursive: true, force: true }); }
});
