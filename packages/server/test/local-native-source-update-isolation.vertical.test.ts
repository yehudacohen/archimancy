// Public issuer/compiler, labelled inert physical declarations; no SQL/Docker effects.
import { mkdtemp, readFile, writeFile, rm, realpath, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { localRuntimeLaunchRestartIdentity } from '../../compiler/src/local-runtime-launch-identity.js';
import { createApiLocalNativeCompilerIssuer } from '../src/local-native-compiler-issuer.js';
it('a one-service body edit preserves unrelated semantics but keeps generation paths for an unproven bundle', async () => {
  const parent = resolve('.archimancy-tmp'); await mkdir(parent, { recursive: true });
  const sourceRoot = await mkdtemp(join(parent, 'neutral-source-update-'));
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-source-update-artifacts-')));
  const entrypoint = join(sourceRoot, 'application.ts');
  const authored = await readFile(resolve('packages/server/test/fixtures/local-native-source-update-app.ts'), 'utf8');
  await writeFile(entrypoint, authored, { mode: 0o600 });
  const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'source-update-neutral',
    entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
    releasedSnapshotRoot: join(root, 'released-source'), configurationEnvironment: {}, environment: 'fresh',
    genericSupervisorRecordPaths: [join(root, 'legacy.json')] });
  try {
    const initial = await issuer.issue('development');
    const before = initial?.compilerExecution?.workloads;
    if (!before) throw new Error('Missing genuine initial compiler workloads');
    await writeFile(entrypoint, authored.replace('alpha-initial', 'alpha-updated'), { mode: 0o600 });
    const updated = await issuer.issue('development'); const after = updated?.compilerExecution?.workloads;
    if (!after) throw new Error('Missing genuine updated compiler workloads');
    expect(updated.selection.selectedPlanDigest).toBe(initial.selection.selectedPlanDigest);
    expect(updated.selection.requirementsDigest).toBe(initial.selection.requirementsDigest);
    const alpha = before.processes.find(value => value.nodeId.includes('server.alpha'));
    const beta = before.processes.find(value => value.nodeId.includes('server.beta'));
    const nextAlpha = after.processes.find(value => value.nodeId === alpha?.nodeId);
    const nextBeta = after.processes.find(value => value.nodeId === beta?.nodeId);
    if (!alpha || !beta || !nextAlpha || !nextBeta) throw new Error('Missing genuine two-service declarations');
    expect(nextAlpha.props.sourceArtifact?.digest).not.toBe(alpha.props.sourceArtifact?.digest);
    expect(nextBeta.props.sourceArtifact?.digest).toBe(beta.props.sourceArtifact?.digest);
    expect(nextBeta.props.args).not.toEqual(beta.props.args);
    expect(nextBeta.props.configurationDigest).toBe(beta.props.configurationDigest);
    // Real framework code includes location-sensitive builtins. No role-only
    // stable cwd or nominal launch proof may hide that unsupported layout.
    expect(nextBeta.props.cwd).not.toBe(beta.props.cwd);
    // The maintained allocator isolates every attempt with a UUID, including
    // unchanged source compiled by a later issuer invocation.
    expect(nextBeta.props.cwd).toMatch(/\/runtime\/[a-f0-9]{64}-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u);
    expect(await localRuntimeLaunchRestartIdentity(after, nextBeta.props)).toBeUndefined();
    expect(await localRuntimeLaunchRestartIdentity(before, beta.props)).toBeUndefined();
    expect(nextBeta.props.healthUrl).toBe(beta.props.healthUrl);
    expect(nextBeta.props.environmentNames).toEqual(beta.props.environmentNames);
    expect(nextBeta.dependencyNodeIds).toEqual(beta.dependencyNodeIds);
  } finally { await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}, 120000);
