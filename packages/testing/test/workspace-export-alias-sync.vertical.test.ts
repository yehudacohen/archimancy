import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { workspaceAliases } from '../../../vitest.workspace-aliases.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));

function exportedSpecifiers(): string[] {
  const specifiers: string[] = [];
  for (const directory of readdirSync(join(root, 'packages'))) {
    let manifest: { name?: string; private?: boolean; exports?: Record<string, unknown> };
    try { manifest = JSON.parse(readFileSync(join(root, 'packages', directory, 'package.json'), 'utf8')); } catch { continue; }
    if (!manifest.name?.startsWith('@archimancy/') || !manifest.exports) continue;
    for (const subpath of Object.keys(manifest.exports)) {
      if (subpath === './package.json' || subpath.includes('*')) continue;
      specifiers.push(subpath === '.' ? manifest.name : `${manifest.name}/${subpath.slice(2)}`);
    }
  }
  return specifiers.sort();
}

// A package subpath is added in package.json exports, tsconfig.json paths and the Vitest aliases together, with
// subpaths before the umbrella entry; otherwise vertical tests import it differently from live tests.
it('lists every exported @archimancy/testing subpath in the tsconfig paths and Vitest aliases', () => {
  const tsconfigPaths = Object.keys(JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8')).compilerOptions.paths);
  const aliases = Object.keys(workspaceAliases());
  const testing = exportedSpecifiers().filter((specifier) => specifier.startsWith('@archimancy/testing'));
  expect(testing).toContain('@archimancy/testing/credential-store');
  for (const specifier of testing) {
    expect(tsconfigPaths, `tsconfig paths ${specifier}`).toContain(specifier);
    expect(aliases, `Vitest alias ${specifier}`).toContain(specifier);
  }
  for (const list of [tsconfigPaths, aliases]) {
    const umbrella = list.indexOf('@archimancy/testing');
    for (const specifier of testing.filter((entry) => entry !== '@archimancy/testing')) expect(list.indexOf(specifier)).toBeLessThan(umbrella);
  }
});
