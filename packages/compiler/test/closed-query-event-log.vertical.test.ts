// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { build } from 'esbuild';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { closedQueryEventLogPlugin } from '../src/bundling/closed-query-event-log.js';
import { generatedRuntimeBanner } from '../src/generated-runtime-banner.js';
import { localRuntimeModuleLocationRefusal, observeLocalRuntimeModuleLocation } from '../src/local-runtime-module-location.js';
import { generatedNodeRuntimeMainFields, generatedRuntimeNodePaths } from '../src/node-module-resolution.js';

it('bundles the real gateway command JetStream publisher with an explicit Node closure', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-event-log-')));
  try {
    const entrypoint = join(root, 'gateway.generated.ts');
    await writeFile(entrypoint, `import { createJetStreamEventLog } from '@archimancy/runtime-nats/event-log';
export { createJetStreamEventLog };`);
    const compile = async (closed: boolean) => build({
      entryPoints: [entrypoint], bundle: true, write: false,
      format: 'esm', platform: 'node', target: 'node22', minify: true,
      mainFields: generatedNodeRuntimeMainFields(), nodePaths: [...generatedRuntimeNodePaths()],
      metafile: true,
      banner: { js: generatedRuntimeBanner },
      plugins: [...(closed ? [closedQueryEventLogPlugin(entrypoint)] : []), archimancyWorkspaceSourcePlugin()],
    });
    const ordinary = await compile(false);
    expect(observeLocalRuntimeModuleLocation(ordinary.outputFiles[0]!.text))
      .toEqual({ independent: false, reason: 'require-or-dynamic-code' });
    const closed = await compile(true);
    const text = closed.outputFiles[0]!.text;
    const location = observeLocalRuntimeModuleLocation(text);
    const diagnostic = localRuntimeModuleLocationRefusal(location);
    if (diagnostic) {
      const { line, column } = diagnostic;
      const excerpt = text.split('\n')[line - 1]?.slice(Math.max(0, column - 81), column + 80);
      throw new Error(JSON.stringify({ diagnostic, excerpt,
        externals: Object.values(closed.metafile!.outputs).flatMap(output => output.imports).filter(row => row.external),
      }));
    }
    expect(location).toEqual({ independent: true });
    const output = Object.values(closed.metafile!.outputs)[0]!;
    expect(output.imports.filter(row => row.external).map(row => row.path)).toEqual(
      expect.arrayContaining(['node:crypto', 'node:net', 'node:tls', 'node:dns']),
    );
    expect(output.imports.every(row => row.kind === 'import-statement')).toBe(true);
    expect(output.imports.some(row => row.path === 'node:fs' || row.path === 'node:path')).toBe(false);
    expect(Object.keys(closed.metafile!.inputs).some(path => path.includes('transport-node'))).toBe(true);
    await writeFile(join(root, 'publisher.mjs'), closed.outputFiles[0]!.text);
    // Fixed neutral module evaluation only. The publisher connects lazily.
    // static-import-exception: loads a module generated during this test.
    const { createJetStreamEventLog } = await import(/* @vite-ignore */ join(root, 'publisher.mjs'));
    const publisher = createJetStreamEventLog({ servers: ['nats://127.0.0.1:4222'], stream: 'NEUTRAL', subjectPrefix: 'neutral' });
    expect(typeof publisher.publish).toBe('function');
    await publisher.drain();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
