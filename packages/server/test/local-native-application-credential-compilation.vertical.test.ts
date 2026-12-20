// Real API compilation of an application-owned provider whose credential is
// secret.env(NAME), supplied by entry NAME of a protected env-format file.
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { captureApiLocalNativeProtectedCredentialFile } from '../src/local-native-operation-api.js';
import { createApiLocalNativeCompilerIssuer, isApiCompilerIssuedLocalWorkloads } from '../src/local-native-compiler-issuer.js';

it('compiles a secret.env provider credential from one file entry without values in plans, props, emitted source or environment', async () => {
  const declared = 'neutral-declared-entry-value', undeclared = 'neutral-undeclared-entry-value';
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-application-credential-')));
  let issuer: ReturnType<typeof createApiLocalNativeCompilerIssuer> | undefined;
  try {
    await chmod(root, 0o700); const path = join(root, 'credentials.env');
    await writeFile(path, `NEUTRAL_OTHER_TOKEN=${undeclared}\nNEUTRAL_RECORD_TOKEN=${declared}\n`, { mode: 0o600, flag: 'wx' });
    const file = await captureApiLocalNativeProtectedCredentialFile({ path });
    const privateArtifactRoot = join(root, 'artifacts');
    await mkdir(privateArtifactRoot, { mode: 0o700 });
    const options = { operationId: 'development', application: 'native-application-credential',
      entrypoint: resolve('packages/server/test/fixtures/local-native-application-credential-app.ts'), compositionName: 'composition',
      profile: 'local', privateArtifactRoot, releasedSnapshotRoot: join(root, 'released'),
      // The host environment never supplies a Local provider credential.
      configurationEnvironment: { NEUTRAL_POSTGRES_CONTEXT: 'inert-daemon', NEUTRAL_RECORD_TOKEN: 'ambient-host-value' },
      genericSupervisorRecordPaths: [join(root, 'legacy.json')] };
    issuer = createApiLocalNativeCompilerIssuer({ ...options, environment: 'fresh', protectedCredentialFile: file });
    const issued = await issuer.issue('development');
    const workloads = issued?.compilerExecution?.workloads;
    if (!workloads) throw new Error('Missing application credential workloads');
    await issuer.prepareApplicationStart(workloads);
    expect(isApiCompilerIssuedLocalWorkloads(workloads)).toBe(true);
    const process = workloads.processes.find(value => value.artifact.role === 'http');
    if (!process) throw new Error('Missing HTTP workload');
    expect(process.privateCredentials).toEqual([expect.objectContaining({ aliases: ['accessToken'] })]);
    expect(process.props.environmentNames).not.toContain('NEUTRAL_RECORD_TOKEN');
    for (const value of [declared, undeclared, 'ambient-host-value']) expect(JSON.stringify(issued)).not.toContain(value);
    expect((await issuer.issue('development'))?.compilerExecution?.workloads).toBe(workloads);
    const generated = gunzipSync(await readFile(join(dirname(process.artifact.source), 'http.generated.ts.gz'))).toString('utf8');
    expect(generated).toContain('requiredNativePrivateProviderCredential');
    expect(generated).not.toContain('"entry":"NEUTRAL_RECORD_TOKEN"');
    for (const value of [declared, undeclared, 'ambient-host-value']) expect(generated).not.toContain(value);
    await writeFile(path, `NEUTRAL_RECORD_TOKEN=${undeclared}\n`);
    expect((await issuer.issue('development'))?.compilerExecution?.workloads).toBe(workloads);
    await expect(issuer.prepareApplicationStart(workloads)).rejects.toThrow('LOCAL_PRIVATE_CREDENTIAL_SOURCE_CHANGED');
  } finally {
    await issuer?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
