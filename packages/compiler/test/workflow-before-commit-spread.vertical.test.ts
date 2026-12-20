import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import ts from 'typescript';
import { compileTypeKroComposition } from '../src/pipeline/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

test('workflow model policy executes a private helper captured through object spread', async () => {
  const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-workflow-policy-'));
  try {
    await mkdir(join(directory, 'migrations'));
    await writeFile(join(directory, 'migrations/0001.sql'), 'CREATE TABLE records (id text PRIMARY KEY, title text NOT NULL);');
    await writeFile(join(directory, 'application.ts'), `
import { app, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
const application = app('policy-spread', { namespace: 'policy-spread' });
application.provide(WorkflowEngine, WorkflowEngine.hatchet({ provision: false,
  namespace: 'policy-spread', hostPort: 'hatchet:7070', apiUrl: 'http://hatchet:8080',
  workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'worker', namespace: 'policy-spread' } }));
const records = pgTable('records', { id: text('id').primaryKey(), title: text('title').notNull() });
const database = application.database.postgres('records', { schema: { records }, migrations: { path: './migrations' } });
const Record = application.model(records, { name: 'Record', database });
Record.create.beforeCommit({}, async function validateRecord(_record, input) {
  const intent = { id: input.id, ...projectIntent(input) };
  if (intent.title !== 'Reviewed') throw new Error('Unexpected title');
});
function projectIntent(input) { return { title: normalizeTitle(input.title) }; }
function normalizeTitle(title) { return title.trim(); }
application.workflow('records.create.v1', {
  input: type({ id: 'string', title: 'string' }), output: type({ id: 'string' }),
}, { retries: 2, authority: [Record.create.all()], principal: input => ({ id: 'writer:' + input.id, claims: {}, authorizationVersion: 'v1' }) }, async input => { await Record.edit(input.id, async () => { await Record.create(input); }); return { id: input.id }; });
export const policyApplication = application.composition;
`);
    const result = await compileTypeKroComposition({
      entrypoint: join(directory, 'application.ts'), compositionName: 'policyApplication',
      outDir: join(directory, 'dist'), runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const artifact = result.value.artifacts.workflowArtifacts[0];
    if (!artifact) throw new Error('Missing workflow artifact');
    const folder = dirname(artifact.sourcePath);
    const policies = (await readdir(folder)).filter(name => name.startsWith('workflow-before-commit-') && name.endsWith('.generated.ts'));
    expect(policies).toHaveLength(1);
    const source = await readFile(join(folder, policies[0] ?? ''), 'utf8');
    const executable = join(directory, 'policy.mjs');
    await writeFile(executable, ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
import assert from 'node:assert/strict';
import { createCallback } from ${JSON.stringify(pathToFileURL(executable).href)};
const policy = createCallback();
await policy({}, { id: 'one', title: ' Reviewed ' }, {});
await assert.rejects(policy({}, { id: 'two', title: 'Wrong' }, {}), /Unexpected title/);
console.log('emitted policy executed');
`], { encoding: 'utf8', timeout: 10000 });
    expect(output).toContain('emitted policy executed');
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 120000);
