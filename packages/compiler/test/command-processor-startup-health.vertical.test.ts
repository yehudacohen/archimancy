import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { app, applicationGraphFor, EventLog } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import ts from 'typescript';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';
import { withLocalQueryMemberEmission } from '../src/application-reactive/local-query-members.js';

it('actual Local command emitter reports a pending startup frontier and keeps waiting, not ready, for a lost dependency', async () => {
  const application = app('neutral-command-startup', { namespace: 'neutral' });
  application.provide(EventLog, EventLog.jetStream());
  const records = pgTable('neutral_startup_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'NeutralStartupRecord', database });
  Record.create.beforeCommit({ history: true }, async function neutralBeforeCommit() {});
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing authored neutral graph');
  const root = await mkdtemp(join(tmpdir(), 'archimancy-neutral-command-startup-'));
  try {
    const artifacts = await withLocalQueryMemberEmission(() =>
      emitGeneratedApplicationProcessors({ graph, outDir: root, entrypoint: import.meta.filename, executionTarget: 'local' }));
    const artifact = artifacts[0];
    if (!artifact) throw new Error('Missing actual command processor');
    const source = await readFile(join(dirname(artifact.sourcePath), 'processor.generated.ts'), 'utf8');
    expect(source).toContain('return invokeApplicationMember(');
    expect(artifact.container.executionFiles?.files.find(file => file.kind === 'entrypoint'))
      .toMatchObject({ path: 'processor.mjs', digest: artifact.digest });
    const parsed = ts.createSourceFile('processor.generated.ts', source, ts.ScriptTarget.Latest, true);
    const nodes = parsed.statements.filter(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === 'retryStartup'
      || ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration => ts.isIdentifier(declaration.name)
        && ['nativeReady', 'processorStartupDependency', 'processorStartupAttempt', 'processorStartupError', 'nativeHealth'].includes(declaration.name.text)));
    expect(nodes).toHaveLength(6);
    let handler: (request: { url: string }, response: { writeHead: (status: number, headers?: object) => { end: (body?: string) => void }; end: () => void }) => void = () => {};
    let clock = 0;
    let release: (value: string) => void = () => {};
    const pending = new Promise<string>(resolve => { release = resolve; });
    const runtime = runInNewContext(nodes.map(node => node.getText(parsed)).join('\n') + '; ({ retryStartup })', {
      // Each clock read is ten minutes later: a lost dependency outlasts any startup deadline.
      requiredIntegerEnv: () => 1, heartbeatPath: 'neutral-heartbeat', Date: { now: () => (clock += 600_000) }, Error,
      operationAuthority: { preparationPhase: 'catalog-stage', preparationWaitPoint: { point: 'advisory-lock', sinceUnixMs: 1000 } },
      createServer: (callback: typeof handler) => { handler = callback; return {}; },
      writeFile: async () => {}, setTimeout: (resolve: () => void) => resolve(), console: { error: () => {} },
    });
    const health = () => {
      let status = 0, body = '';
      handler({ url: '/ready' }, { writeHead: value => { status = value; return { end: value => { body = value ?? ''; } }; }, end: () => {} });
      return { status, body: JSON.parse(body) };
    };
    const operation = runtime.retryStartup('PostgreSQL operation authority', () => pending);
    expect(health()).toMatchObject({ status: 503, body: { ready: false, startupDependency: 'PostgreSQL operation authority', startupAttempt: 1, operationAuthorityWaitPoint: 'advisory-lock', operationAuthorityWaitSinceUnixMs: 1000 } });
    release('done'); await expect(operation).resolves.toBe('done');
    const failure = new Error('neutral-dependency-failed');
    let attempts = 0;
    let observed: ReturnType<typeof health> | undefined;
    const recovered = runtime.retryStartup('neutral event log', async () => {
      attempts += 1;
      if (attempts === 3) observed = health();
      if (attempts < 4) throw failure;
      return 'recovered';
    });
    await expect(recovered).resolves.toBe('recovered');
    expect(observed).toMatchObject({ status: 503, body: { ready: false, startupDependency: 'neutral event log', startupAttempt: 3, lastError: failure.message } });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);
