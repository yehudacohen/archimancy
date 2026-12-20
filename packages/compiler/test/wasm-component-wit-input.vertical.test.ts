import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const componentizer = vi.hoisted(() => ({
  moduleLoads: 0,
  run: vi.fn(async (_options: unknown) => ({
    component: Uint8Array.from([0x00, 0x61, 0x73, 0x6d]),
    imports: [],
  })),
}));

vi.mock('@bytecodealliance/componentize-js', () => {
  componentizer.moduleLoads++;
  return { componentize: componentizer.run };
});

import { emitWasmComponentArtifact } from '../src/wasm-component/index.js';

const roots: string[] = [];

afterEach(async () => {
  componentizer.run.mockClear();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('WASM component WIT input', () => {
  it('reads the exact emitted artifact and supplies inline WIT to ComponentizeJS', async () => {
    expect(componentizer.moduleLoads).toBe(0);
    const root = await mkdtemp(join(tmpdir(), 'archimancy-wit-input-'));
    roots.push(root);
    const javascriptBundlePath = join(root, 'bundle', 'handler.js');
    const witPath = join(root, 'contract', 'archimancy-handler.wit');
    const outDir = join(root, 'wasm');
    const witWorld = `package archimancy:handler;

world handler {
  export handle: func(input-json: string) -> result<string, string>;
}
`;
    await Promise.all([mkdir(join(root, 'bundle')), mkdir(join(root, 'contract'))]);
    await writeFile(javascriptBundlePath, 'export function handle(value) { return value; }\n');
    await writeFile(witPath, witWorld);

    const result = await emitWasmComponentArtifact({
      javascriptBundlePath,
      witPath,
      outDir,
      disableFeatures: ['random'],
    });

    expect(result.ok).toBe(true);
    expect(componentizer.moduleLoads).toBe(1);
    expect(componentizer.run).toHaveBeenCalledOnce();
    expect(componentizer.run).toHaveBeenCalledWith({
      sourcePath: javascriptBundlePath,
      witWorld,
      worldName: 'handler',
      disableFeatures: ['random'],
      env: false,
    });
    expect(componentizer.run.mock.calls[0]?.[0]).not.toHaveProperty('witPath');
    if (result.ok) {
      expect([...await readFile(result.value.path)]).toEqual([0x00, 0x61, 0x73, 0x6d]);
    }
  });
});
