import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { localRuntimeAdmissionFailure } from '@archimancy/compiler';
import { expect, test } from 'vitest';
import { withLocalCompiledGenerationCacheDirectory } from '../../compiler/src/pipeline/local-compiled-generation-cache.js';
import { runCli } from '../src/cli-implementation.js';

async function preview(cwd: string, args: readonly string[], command = 'dev') {
  const stdout: string[] = [], stderr: string[] = [];
  const status = await runCli([command, '--admit-only', ...args], {
    cwd, stdout: line => stdout.push(line), stderr: line => stderr.push(line),
  });
  expect(stdout).toHaveLength(1);
  expect(stderr).toEqual([]);
  return { status, report: JSON.parse(stdout[0] ?? 'null') };
}

test('admits declared providers and role bootstraps with preview values and restores the compile', async () => {
  const fixtureSource = resolve('packages/server/test/fixtures');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-admission-cli-')));
  const source = await mkdtemp(join(fixtureSource, '.local-admission-preview-'));
  try {
    const authored = await readFile(join(fixtureSource, 'local-native-api-nested-identity-query-app.ts'), 'utf8');
    const application = authored.replace('../../../compiler/test/fixtures/', '../../../../compiler/test/fixtures/')
      .replace('export const composition = application.composition;', `
application.role('operator').bootstrapFromProfile('local', IdentityProvider, {
  kind: 'human', id: config.env('NEUTRAL_OPERATOR_ID'), issuer: config.env('NEUTRAL_OPERATOR_ISSUER'), subject: config.env('NEUTRAL_OPERATOR_SUBJECT'),
});
export const composition = application.composition;`);
    await writeFile(join(source, 'app.ts'), application, { flag: 'wx', mode: 0o600 });
    await writeFile(join(source, 'package.json'), JSON.stringify({
      name: 'neutral-admission-preview', private: true,
      archimancy: { entrypoint: 'app.ts', compositionName: 'composition' },
    }), { flag: 'wx' });
    const manifestDirectory = join(source, '.archimancy', 'web-artifacts');
    await mkdir(manifestDirectory, { recursive: true });
    const staleManifest = join(manifestDirectory, 'server.json');
    const obsolete = JSON.stringify({ apiVersion: 'archimancy.webArtifact/v1alpha1', target: 'server' });
    await writeFile(staleManifest, obsolete, { flag: 'wx' });
    await withLocalCompiledGenerationCacheDirectory(join(root, 'cache'), async () => {
      const cold = await preview(source, ['--profile', 'local']);
      expect(cold).toMatchObject({ status: 0, report: { ok: true, phase: 'ready', compileCache: ['compile-cache-miss'] } });
      expect(cold.report).not.toHaveProperty('code');
      const warm = await preview(source, ['--profile', 'local'], 'plan');
      expect(warm).toMatchObject({ status: 0, report: { ok: true, compileCache: ['compile-cache-hit'] } });
    });
    expect(await readFile(staleManifest, 'utf8')).toBe(obsolete);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(source, { recursive: true, force: true });
  }
}, 240_000);

test('returns usage status for conflicting modes and malformed flags without printing arbitrary input', async () => {
  const result = await preview(process.cwd(), ['--protected-credential-file', 'sample-ignored-file']);
  expect(result).toMatchObject({ status: 2, report: { ok: false, phase: 'usage', code: 'LOCAL_ADMISSION_PREVIEW_OPTIONS_INVALID' } });
  const malformed = await preview(process.cwd(), ['--unrecognized-option']);
  expect(malformed).toMatchObject({ status: 2, report: result.report });
});

test('keeps only closed typed details along the refusal chain', () => {
  const first = Object.assign(new Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED: ignored-message'), {
    emissionFailure: { phase: 'artifact-emission', category: 'unknown', check: 'unknown' }, arbitrary: 'ignored-extra',
  });
  const second = Object.assign(new Error('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH', { cause: first }), {
    graphMismatch: { memberKind: 'graph', pathClass: 'structure' },
  });
  Object.defineProperty(second, 'emissionFailure', { get() { throw new Error('unsafe getter'); } });
  expect(localRuntimeAdmissionFailure(second)).toMatchObject({
    code: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH',
    details: [
      { graphMismatch: { memberKind: 'graph', pathClass: 'structure' } },
      { emissionFailure: { phase: 'artifact-emission', category: 'unknown', check: 'unknown' } },
    ],
  });
  expect(JSON.stringify(localRuntimeAdmissionFailure(second))).not.toContain('ignored');
});

test('names the coded member of a combined refusal', () => {
  const member = new Error('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH: ignored-member-message');
  const combined = new AggregateError([new Error('ignored-uncoded'), member], 'Application apply and controller failed.');
  const refusal = localRuntimeAdmissionFailure(new Error('ignored-outer', { cause: combined }));
  expect(refusal.code).toBe('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH');
  expect(JSON.stringify(refusal)).not.toContain('ignored');
});
