import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { missingPackageBuilds } from './check-package-builds-present.mjs';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(packages: Record<string, { entry: string; built: boolean }>) {
  const root = mkdtempSync(join(tmpdir(), 'package-builds-'));
  roots.push(root);
  for (const [name, { entry, built }] of Object.entries(packages)) {
    const directory = join(root, 'packages', name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, exports: { '.': { import: entry } } }));
    if (built) {
      mkdirSync(join(directory, 'dist'), { recursive: true });
      writeFileSync(join(directory, entry), '');
    }
  }
  return root;
}

describe('check-package-builds-present', () => {
  it('names each package whose build output is missing', () => {
    const root = workspace({
      built: { entry: './dist/index.js', built: true },
      unbuilt: { entry: './dist/index.js', built: false },
    });
    expect(missingPackageBuilds(root, ['packages/built', 'packages/unbuilt'])).toEqual(['packages/unbuilt/dist/index.js']);
  });

  it('requires only the packages build:packages builds', () => {
    const root = workspace({ private: { entry: './dist/index.js', built: false } });
    expect(missingPackageBuilds(root, [])).toEqual([]);
  });

  it('ignores packages that export source rather than build output', () => {
    const root = workspace({ source: { entry: './src/index.ts', built: false } });
    expect(missingPackageBuilds(root, ['packages/source'])).toEqual([]);
  });
});
