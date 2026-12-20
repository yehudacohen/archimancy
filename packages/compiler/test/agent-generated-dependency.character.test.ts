import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { build, transform } from 'esbuild';
import { AI } from '@archimancy/ai';
import {
  app,
  applicationGraphFor,
  IdentityProvider,
} from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationAgents } from '../src/application-agents/index.js';

const exec = promisify(execFile);

// Retained roadmap reproduction for the repaired package boundary. It does not
// endorse installation configuration or make canonical convergence complete.
it('resolves the actual generated agent dependency from its owning installed compiler', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-agent-dependency-'));
  try {
    const compiler = join(root, 'node_modules/.bun/compiler-fixture/node_modules/@archimancy/compiler');
    const dependency = join(dirname(compiler), 'deployment-compiler');
    const helper = join(compiler, 'dist/node-module-resolution.mjs');
    const generated = join(root, 'generated/agent.generated.mjs');
    await mkdir(dirname(helper), { recursive: true });
    await mkdir(dependency, { recursive: true });
    await mkdir(dirname(generated), { recursive: true });
    const application = app('legacy-agent-dependency', {
      namespace: 'legacy-agent-dependency',
    });
    application.provide(AI, AI.deterministic({ fixture: { response: 'unused' } }));
    application.provide(
      IdentityProvider,
      IdentityProvider.deterministic({
        mode: 'starter',
        application: 'legacy-agent-dependency',
        subject: 'test',
        audience: ['legacy-agent-dependency'],
        catalogRevision: 'test',
        authorityRevision: 'test',
      }),
    );
    const records = pgTable('legacy_agent_dependency_records', {
      id: text('id').primaryKey(),
    });
    const database = application.database.postgres('application', {
      schema: { records },
      migrations: { path: './drizzle' },
    });
    const Record = application.model(records, { name: 'Record', database });
    const identity = application.serviceIdentity('assistant');
    identity.can(Record.create);
    application.gateway('tools', {
      commands: [Record.create],
      authorizeCommand: async () => true,
      deployment: {
        namespace: 'legacy-agent-dependency',
        cursorSecret: { name: 'cursor', key: 'key' },
      },
    });
    application.agent(
      'assistant',
      {
        identity,
        model: AI.model('assistant', { capabilities: [AI.chat] }),
        instructions: 'Return the admitted answer.',
        tools: [Record.create],
      },
      async (request, context) => ({
        threadId: request.threadId,
        runId: context.runId,
      }),
    );
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Missing legacy agent graph.');
    const [artifact] = await emitGeneratedApplicationAgents({
      graph,
      outDir: join(root, 'actual-emission'),
      entrypoint: import.meta.filename,
    });
    if (!artifact) throw new Error('Missing legacy generated agent artifact.');
    const source = await readFile(
      join(dirname(artifact.sourcePath), 'agent.generated.ts'),
      'utf8',
    );
    const statement = source.match(/^import \{ materializeInstallationValue as materializeDeploymentInstallationValue \} from '@archimancy\/deployment-compiler\/installation-materialization';$/m)?.[0];
    expect(statement, 'Pin the actual generated import, not an invented dependency').toBeDefined();
    if (!statement) throw new Error('Agent dependency boundary changed; revise the reproduction.');
    const specifier = '@archimancy/deployment-compiler/installation-materialization';
    await writeFile(join(dependency, 'package.json'), JSON.stringify({
      name: '@archimancy/deployment-compiler', type: 'module',
      exports: { './installation-materialization': './implementation.mjs' },
    }));
    // Controlled package sentinel: no installation behavior or credentials.
    await writeFile(join(dependency, 'implementation.mjs'), 'export const materializeInstallationValue = value => value;\n');
    const originalHelper = await readFile(new URL('../src/node-module-resolution.ts', import.meta.url), 'utf8');
    await writeFile(helper, (await transform(originalHelper, { loader: 'ts', format: 'esm' })).code);
    await writeFile(generated, `${statement}\nexport const value = materializeDeploymentInstallationValue('fixture');\n`);
    const probe = join(compiler, 'dist/probe.mjs');
    await writeFile(probe, `
import { createRequire } from 'node:module';
import { generatedRuntimeNodePaths } from './node-module-resolution.mjs';
console.log(JSON.stringify({
  dependency: createRequire(import.meta.url).resolve(${JSON.stringify(specifier)}),
  nodePaths: generatedRuntimeNodePaths(${JSON.stringify(root)}),
}));
`);
    const { stdout } = await exec(process.execPath, [probe], { cwd: root });
    const observed = JSON.parse(stdout);
    expect(observed.dependency).toBe(await realpath(join(dependency, 'implementation.mjs')));
    // The dependency exists and Node resolves it from its owner. The baseline
    // generated bundler roots omit that owner ancestor and cannot resolve it.
    await expect(build({ entryPoints: [generated], absWorkingDir: root,
      bundle: true, write: false, platform: 'node', format: 'esm',
      nodePaths: observed.nodePaths, logLevel: 'silent',
    })).resolves.toBeDefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
