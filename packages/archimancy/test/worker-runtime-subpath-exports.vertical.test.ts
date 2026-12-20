import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as processorRuntime from '../src/processor-runtime.js';
import * as projectionWorkerRuntime from '../src/projection-worker-runtime.js';
import * as searchRuntimeEntry from '../src/search-runtime-entry.js';
import * as streamWorkerRuntime from '../src/stream-worker-runtime.js';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(testDir, '..', '..', '..');

type RuntimeSubpath =
  | './search-runtime'
  | './projection-worker-runtime'
  | './stream-worker-runtime'
  | './processor-runtime';

const runtimeEntries: Readonly<
  Record<RuntimeSubpath, { readonly expectedDist: string; readonly exports: Readonly<Record<string, unknown>> }>
> = {
  './search-runtime': {
    expectedDist: './dist/search-runtime-entry.js',
    exports: searchRuntimeEntry,
  },
  './projection-worker-runtime': {
    expectedDist: './dist/projection-worker-runtime.js',
    exports: projectionWorkerRuntime,
  },
  './stream-worker-runtime': {
    expectedDist: './dist/stream-worker-runtime.js',
    exports: streamWorkerRuntime,
  },
  './processor-runtime': {
    expectedDist: './dist/processor-runtime.js',
    exports: processorRuntime,
  },
};

function extractCompilerWorkerImports(source: string, subpath: RuntimeSubpath): readonly string[] {
  const escapedSubpath = subpath.slice(1).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const pattern = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*['"]@archimancy/archimancy${escapedSubpath}['"]`, 'gu');
  const symbols = new Set<string>();
  for (const match of source.matchAll(pattern)) {
    const clause = match[1] ?? '';
    for (const rawPart of clause.split(',')) {
      const cleaned = rawPart.replace(/\$\{[^}]*\}/gu, '').trim();
      if (!cleaned) continue;
      const [imported] = cleaned.split(/\s+as\s+/u);
      const name = imported?.trim();
      if (name && /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(name)) {
        symbols.add(name);
      }
    }
  }
  return [...symbols].sort();
}

describe('Generated worker runtime subpath exports', () => {
  it('re-exports every compiler-imported symbol from the exact package.json runtime subpath entry', () => {
    // typecast: Parsed package.json manifest carries the package exports map.
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'packages', 'archimancy', 'package.json'), 'utf8')) as {
      readonly exports: Readonly<Record<string, { readonly import?: string }>>;
    };
    const compilerSources = [
      readFileSync(join(repoRoot, 'packages', 'compiler', 'src', 'application-reactive', 'index.ts'), 'utf8'),
      readFileSync(join(repoRoot, 'packages', 'compiler', 'src', 'application-processors', 'index.ts'), 'utf8'),
    ].join('\n');

    const subpaths: readonly RuntimeSubpath[] = [
      './search-runtime',
      './projection-worker-runtime',
      './stream-worker-runtime',
      './processor-runtime',
    ];
    for (const subpath of subpaths) {
      const entry = runtimeEntries[subpath];
      expect(pkg.exports[subpath]?.import).toBe(entry.expectedDist);
      const importedSymbols = extractCompilerWorkerImports(compilerSources, subpath);
      expect(importedSymbols.length).toBeGreaterThan(0);
      const missing = importedSymbols.filter((symbol) => !(symbol in entry.exports));
      expect(missing, `Missing exports on @archimancy/archimancy${subpath.slice(1)}`).toEqual([]);
    }

    // Explicitly assert idle-polling / Postgres NOTIFY helpers on every worker runtime subpath.
    expect(searchRuntimeEntry.ARCHIMANCY_PG_NOTIFY_MODEL_CHANGES_CHANNEL).toBe('archimancy_model_changes_ready');
    expect(typeof searchRuntimeEntry.createAdaptiveIdlePoller).toBe('function');
    expect(typeof searchRuntimeEntry.subscribePostgresNotifyWakeup).toBe('function');
    expect(typeof projectionWorkerRuntime.createAdaptiveIdlePoller).toBe('function');
    expect(streamWorkerRuntime.ARCHIMANCY_PG_NOTIFY_PUBLIC_STREAM_CHANNEL).toBe('archimancy_public_stream_ready');
    expect(typeof streamWorkerRuntime.createAdaptiveIdlePoller).toBe('function');
    expect(typeof streamWorkerRuntime.subscribePostgresNotifyWakeup).toBe('function');
    expect(processorRuntime.ARCHIMANCY_PG_NOTIFY_OUTBOX_CHANNEL).toBe('archimancy_outbox_ready');
    expect(typeof processorRuntime.createAdaptiveIdlePoller).toBe('function');
    expect(typeof processorRuntime.subscribePostgresNotifyWakeup).toBe('function');
  });
});
