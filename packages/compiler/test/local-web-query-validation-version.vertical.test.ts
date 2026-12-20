// Real captured manifest/files and genuine graph; no web/compiler child executes.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ApplicationHost, app, applicationGraphFor } from '@archimancy/archimancy';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { captureLocalApplicationWebArtifact, compilationLocalApplicationWebArtifact, withCapturedLocalApplicationWebArtifact } from '../src/application-host/local-web-artifact.js';
import { localApplicationRuntimeSourceIdentity } from '../src/pipeline/local-application-runtime.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const code = 'LOCAL_WEB_QUERY_VALIDATION_ARTIFACT_VERSION_UNSUPPORTED';
async function fixture(protocol?: string, withFile = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-web-query-version-')));
  await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true }); await mkdir(join(root, 'dist/server'), { recursive: true });
  const source = 'export const neutral=true;', artifacts = [{ path: 'server/index.mjs', bytes: Buffer.byteLength(source), digest: hash(source) }];
  if (withFile) await writeFile(join(root, 'dist/server/index.mjs'), source);
  const manifest = { apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'app.ts', output: 'dist', target: 'server',
    entrypoint: 'server/index.mjs', digest: 'sha256:' + hash(JSON.stringify(artifacts)), artifacts,
    ...(protocol === undefined ? {} : { queryValidationProtocol: protocol }) };
  const path = join(root, '.archimancy/web-artifacts/server.json'); await writeFile(path, JSON.stringify(manifest));
  await writeFile(join(root, 'app.ts'), '// neutral source descriptor, not executed');
  return { root, path, manifest, entrypoint: join(root, 'app.ts'), close: () => rm(root, { recursive: true, force: true }) };
}
function graph(queries: boolean) {
  const application = app('neutral-web-schema-version');
  application.provide(ApplicationHost, ApplicationHost.managed({ name: 'neutral-web-schema-host' }));
  if (queries) {
    const records = pgTable('neutral_web_schema_records', { id: text('id').primaryKey() });
    const database = application.database.postgres('records', { schema: { records } });
    const Record = application.model(records, { name: 'Record', database });
    Record.query({ input: type({}), output: type({ summary: 'string' }), database, authorize: () => true }, async function readSummary() { return { summary: 'valid' }; });
  }
  const result = applicationGraphFor(application.composition); if (!result) throw new Error('MISSING_NEUTRAL_GRAPH'); return result;
}

it('refuses a missing protocol before reading missing captured executable files', async () => {
  const f = await fixture(undefined, false);
  try { await expect(captureLocalApplicationWebArtifact(f.entrypoint, { requireQueryValidationProtocol: true })).rejects.toThrow(code); }
  finally { await f.close(); }
});

it.each([undefined, 'archimancy.jsonSchemaCallable/v1', 'archimancy.jsonSchemaCallable/v2', 'future'])('refuses stale captured query builds at the actual native source snapshot (%s)', async protocol => {
  const f = await fixture(protocol);
  try { await expect(localApplicationRuntimeSourceIdentity(graph(true), f.entrypoint)).rejects.toThrow(code); }
  finally { await f.close(); }
});

it('accepts a current captured query build and binds its protocol into source identity', async () => {
  const f = await fixture(jsonSchemaCallableValidationProtocol);
  try {
    const identity = await localApplicationRuntimeSourceIdentity(graph(true), f.entrypoint);
    expect(identity).toMatch(/^sha256:[a-f0-9]{64}$/u);
    const before = await captureLocalApplicationWebArtifact(f.entrypoint);
    expect(before?.queryValidationProtocol).toBe(jsonSchemaCallableValidationProtocol);
    await writeFile(f.path, JSON.stringify({ ...f.manifest, queryValidationProtocol: 'old' }));
    const after = await captureLocalApplicationWebArtifact(f.entrypoint);
    expect(after?.identity).not.toBe(before?.identity);
    expect(await readFile(join(f.root, 'dist/server/index.mjs'), 'utf8')).toBe('export const neutral=true;');
    await expect(localApplicationRuntimeSourceIdentity(graph(true), f.entrypoint)).rejects.toThrow(code);
  } finally { await f.close(); }
});

it('refuses stale captured hosts even when the graph has no query nodes', async () => {
  const f = await fixture();
  try { await expect(localApplicationRuntimeSourceIdentity(graph(false), f.entrypoint)).rejects.toThrow(code); }
  finally { await f.close(); }
});

it('refuses a stale web capture at direct emission and private scoped-emission boundaries', async () => {
  const f = await fixture('archimancy.jsonSchemaCallable/v2');
  try {
    await expect(compilationLocalApplicationWebArtifact(f.entrypoint)).rejects.toThrow(code);
    const old = await captureLocalApplicationWebArtifact(f.entrypoint);
    if (!old) throw new Error('MISSING_STALE_CAPTURE');
    await expect(withCapturedLocalApplicationWebArtifact(f.entrypoint, old,
      () => compilationLocalApplicationWebArtifact(f.entrypoint))).rejects.toThrow(code);
  } finally { await f.close(); }
});
