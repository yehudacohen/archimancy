import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

const parent = vi.hoisted(() => ({ transforms: 0 }));
vi.mock('../src/bundling/compiler-esbuild-api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/bundling/compiler-esbuild-api.js')>(),
  transform: async () => { parent.transforms++; throw new Error('PARENT_TRANSFORM_MUST_NOT_RUN'); },
}));

import { assertLocalRuntimeEntrypoint, withIsolatedNativeRuntimePreflight } from '../src/pipeline/local-runtime-entrypoint-validation.js';

it('runs native parsing in the canonical child while CLI parsing keeps its existing realm', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-native-preflight-'));
  const source = join(root, 'entry.mjs'), marker = join(root, 'must-not-execute');
  const text = `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'BAD'); throw Error('MUST_NOT_EXECUTE');`;
  await writeFile(source, text);
  const input = { workload: 'http:provider.neutral-host', source, digest: `sha256:${createHash('sha256').update(text).digest('hex')}` };
  parent.transforms = 0;
  try {
    await expect(withIsolatedNativeRuntimePreflight(() => assertLocalRuntimeEntrypoint(input))).resolves.toBeUndefined();
    expect(parent.transforms).toBe(0);
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(assertLocalRuntimeEntrypoint(input)).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID');
    expect(parent.transforms).toBe(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps named source/digest refusals after native child retirement without parent parsing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-native-refusal-'));
  const source = join(root, 'entry.mjs'), text = 'void module;';
  await writeFile(source, text);
  const input = { workload: 'http:provider.neutral-host', source, digest: `sha256:${createHash('sha256').update(text).digest('hex')}` };
  parent.transforms = 0;
  try {
    await expect(withIsolatedNativeRuntimePreflight(() => assertLocalRuntimeEntrypoint(input)))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED: workload=http:provider.neutral-host specifier=module/exports');
    await writeFile(source, 'export const changed=1;');
    await expect(withIsolatedNativeRuntimePreflight(() => assertLocalRuntimeEntrypoint(input)))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_CHANGED: workload=http:provider.neutral-host');
    expect(parent.transforms).toBe(0);
  } finally { await rm(root, { recursive: true, force: true }); }
});
