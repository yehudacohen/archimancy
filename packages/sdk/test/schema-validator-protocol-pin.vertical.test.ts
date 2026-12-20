// Source-only fingerprint/reproof. Build child execution is an inert refusal;
// no real compiler, Worker, application process, provider or network runs.
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { buildPublishablePackages } from '../../../scripts/build-publishable-packages.mjs';
import { assertSchemaValidatorProtocol, schemaValidatorProtocolIdentity, updateSchemaValidatorProtocol } from '../../../scripts/schema-validator-protocol.mjs';
import { jsonSchemaCallableValidationProtocol } from '../src/schema-runtime.js';

const child = vi.hoisted(() => ({ calls: 0 }));
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(),
  execFile(...args: unknown[]) { child.calls++; const callback = args.at(-1); if (typeof callback === 'function') callback(new Error('MUST_NOT_START_COMPILER_CHILD')); },
}));
const source = 'packages/sdk/src/schema-runtime.ts';
const inputs = [
  'packages/archimancy/src/application-query-runtime.ts',
  'packages/archimancy/src/application-schema-validation-failure.ts',
  'packages/archimancy/src/application-schema-validation.ts',
  'packages/sdk/src/arktype-schema-reference-identity.ts',
  'packages/sdk/src/json-schema-keyword-work.ts',
  'packages/sdk/src/json-schema-validation-budget.ts', source,
];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'neutral-schema-protocol-'));
  for (const path of inputs) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), await readFile(resolve(path))); }
  return { root, close: () => rm(root, { recursive: true, force: true }) };
}

it('derives the actual v4 protocol from the complete owned runtime closure rather than an editable test pin', async () => {
  const proof = await schemaValidatorProtocolIdentity();
  expect(proof.marker).toBe(jsonSchemaCallableValidationProtocol);
  expect(proof.marker).toMatch(/^archimancy\.jsonSchemaCallable\/v4\+sha256:[a-f0-9]{64}$/u);
  expect(proof.inputs.map(input => input.path)).toEqual(inputs);
  expect(proof.inputs.find(input => input.path === source)?.mode).toBe('protocol-literal-masked');
  expect(await assertSchemaValidatorProtocol()).toEqual(proof);
});

it.each(inputs)('forces the full protocol value to change after an input edit: %s', async path => {
  const f = await fixture();
  try {
    const old = await assertSchemaValidatorProtocol(f.root);
    await writeFile(join(f.root, path), (await readFile(join(f.root, path), 'utf8')) + '\n// neutral source edit\n');
    await expect(assertSchemaValidatorProtocol(f.root)).rejects.toThrow('SCHEMA_VALIDATOR_PROTOCOL_SOURCE_STALE');
    const changed = await schemaValidatorProtocolIdentity(f.root);
    expect(changed.observedMarker).toBe(old.marker); expect(changed.marker).not.toBe(old.marker);
    const updated = await updateSchemaValidatorProtocol(f.root);
    expect(updated.marker).not.toBe(old.marker); expect(updated.observedMarker).toBe(updated.marker);
    expect((await readFile(join(f.root, source), 'utf8'))).toContain(updated.marker);
  } finally { await f.close(); }
});

it('tracks new relative runtime inputs and ignores erased imports without reading them', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'packages/sdk/src/neutral-extra.ts'), 'export const neutral = 1;');
    const original = await readFile(join(f.root, source), 'utf8');
    await writeFile(join(f.root, source), "import './neutral-extra.js';\nimport type { Missing } from './NOT_PRESENT.js';\n" + original);
    const proof = await updateSchemaValidatorProtocol(f.root);
    expect(proof.inputs.map(input => input.path)).toContain('packages/sdk/src/neutral-extra.ts');
    expect(proof.inputs.map(input => input.path)).not.toContain('packages/sdk/src/NOT_PRESENT.ts');
  } finally { await f.close(); }
});

it.each(["import '@neutral/unaccounted';\n", "const future = () => import('./unknown.js');\n"])(
  'refuses an unaccounted runtime import instead of leaving it outside the fingerprint (%s)', async prefix => {
    const f = await fixture();
    try { await writeFile(join(f.root, source), prefix + await readFile(join(f.root, source), 'utf8'));
      await expect(schemaValidatorProtocolIdentity(f.root)).rejects.toThrow(/SCHEMA_VALIDATOR_PROTOCOL_.*IMPORT_UNACCOUNTED/u);
    } finally { await f.close(); }
  });

it('does not mask executable protocol initializers', async () => {
  const f = await fixture();
  try {
    const original = await readFile(join(f.root, source), 'utf8');
    await writeFile(join(f.root, source), original.replace(/(jsonSchemaCallableValidationProtocol = )(.+?)( as const;)/u, '$1(() => $2)()$3'));
    await expect(schemaValidatorProtocolIdentity(f.root)).rejects.toThrow('SCHEMA_VALIDATOR_PROTOCOL_LITERAL_INVALID');
  } finally { await f.close(); }
});

it('refuses a stale canonical build before deleting output or starting tsc', async () => {
  const f = await fixture(), before = child.calls;
  try {
    // The maintained build checks the real source catalogue before the
    // fingerprint. Give this private fixture its own tracked source boundary.
    const declaration = 'publish-source-inputs.json';
    await writeFile(join(f.root, declaration), JSON.stringify({ schema: 'archimancy.publishSourceInputs/v1', generated: [] }));
    execFileSync('git', ['init', '--quiet', '--template='], { cwd: f.root });
    execFileSync('git', ['add', '--', ...inputs, declaration], { cwd: f.root });
    await mkdir(join(f.root, 'node_modules'));
    await mkdir(join(f.root, '.package-build')); await writeFile(join(f.root, '.package-build/sentinel'), 'untouched');
    await writeFile(join(f.root, source), (await readFile(join(f.root, source), 'utf8')) + '\n// neutral build drift\n');
    await expect(buildPublishablePackages({ root: f.root })).rejects.toThrow('SCHEMA_VALIDATOR_PROTOCOL_SOURCE_STALE');
    expect(await readFile(join(f.root, '.package-build/sentinel'), 'utf8')).toBe('untouched');
    expect(child.calls).toBe(before);
  } finally { await f.close(); }
});
