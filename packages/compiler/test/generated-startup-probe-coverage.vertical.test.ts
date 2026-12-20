// Every generated workload container that declares a liveness probe also gets a
// startup probe, or liveness kills a slow-starting worker before it listens.
// Emitters write probes inline, so this guards the single seam they all use.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const packagesRoot = join(import.meta.dirname, '..', '..');
const sourceRoots = ['compiler/src', 'archimancy/src', 'deployment-typekro/src'];

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith('.ts')).map((entry) => join(entry.parentPath, entry.name));
}

it('never writes a livenessProbe property without a startup probe beside it', async () => {
  const offenders: string[] = [];
  for (const root of sourceRoots) {
    for (const file of await sourceFiles(join(packagesRoot, root))) {
      const source = await readFile(file, 'utf8');
      for (const match of source.matchAll(/\blivenessProbe:/gu)) {
        // Emitters spread generatedLivenessWithStartupProbe(...) in place of the
        // property; a literal property needs an explicit startupProbe next to it.
        const around = source.slice(Math.max(0, match.index - 400), match.index + 400);
        if (!around.includes('startupProbe') && !around.includes('StartupProbe')) offenders.push(`${file.slice(packagesRoot.length + 1)}: ${source.slice(match.index, match.index + 70)}`);
      }
    }
  }
  expect(offenders).toEqual([]);
});
