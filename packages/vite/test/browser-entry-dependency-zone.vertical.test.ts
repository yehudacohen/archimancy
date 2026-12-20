// typecast-file-boundary: the module-listing plugin reads Rollup's output chunk records.
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'vite';
import { describe, expect, it } from 'vitest';
import { archimancyVite } from '../src/index.js';

const fixtureRoot = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const workspaceNodeModules = resolve(fixtureRoot, '../../../../node_modules');

/** The public entries an application ships to the browser. */
const browserEntries = [
  '@archimancy/client',
  '@archimancy/identity/client',
  '@archimancy/react',
  '@archimancy/react/identity',
] as const;

/** Bundles `source` as a browser build with the Archimancy plugin and returns the `@archimancy/core` modules it kept. */
async function buildBrowserEntry(source: string): Promise<readonly string[]> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-browser-entry-zone-'));
  const coreModules = new Set<string>();
  const listCore: Plugin = {
    name: 'fixture-list-core-modules',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue;
        for (const id of Object.keys(output.modules)) {
          const match = /\/(?:node_modules\/@archimancy\/core|packages\/core)\/(?:dist|src)\/(.+)$/u.exec(id.replaceAll('\\', '/'));
          if (match?.[1]) coreModules.add(match[1]);
        }
      }
    },
  };
  try {
    await symlink(workspaceNodeModules, join(root, 'node_modules'), 'dir');
    await writeFile(join(root, 'entry.js'), source);
    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [archimancyVite({ application: join(fixtureRoot, 'application.ts') }), listCore],
      build: {
        emptyOutDir: true,
        minify: false,
        outDir: 'dist/client',
        rollupOptions: { input: join(root, 'entry.js'), output: { entryFileNames: 'assets/entry.js' } },
      },
    });
    return [...coreModules].sort();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('browser entries stay inside the browser dependency zone', () => {
  it.each(browserEntries)('%s bundles for the browser with only browser-safe core modules', async (specifier) => {
    // A namespace import keeps every export, so the whole public entry is checked, not one tree-shaken path.
    const core = await buildBrowserEntry(`import * as entry from '${specifier}';\nconsole.log(entry);\n`);
    expect(core.every((module) => /^(?:canonical-json|application-approval-required)\.(?:js|ts)$/u.test(module))).toBe(true);
  }, 120_000);

  it('refuses a browser bundle that reaches the core root', async () => {
    await expect(buildBrowserEntry("import { applicationApprovalsPath } from '@archimancy/core';\nconsole.log(applicationApprovalsPath);\n"))
      .rejects.toThrow(/server-only package @archimancy\/core/);
  }, 120_000);
});
