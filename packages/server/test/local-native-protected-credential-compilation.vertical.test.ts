import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { captureApiLocalNativeProtectedCredentialSource } from '../src/local-native-operation-api.js';
import { createApiLocalNativeCompilerIssuer, isApiCompilerIssuedLocalWorkloads } from '../src/local-native-compiler-issuer.js';

it('compiles an exact authored protected source without bytes in plans, props or environment and reuses unchanged custody', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-protected-compile-')));
  let issuer: ReturnType<typeof createApiLocalNativeCompilerIssuer> | undefined;
  try {
    await chmod(root, 0o700); const path = join(root, 'credential');
    await writeFile(path, 'neutral-private-byte-value\n', { mode: 0o600, flag: 'wx' });
    const source = await captureApiLocalNativeProtectedCredentialSource({ path,
      reference: { apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-private-system', name: 'neutral-provider-token', key: 'accessToken' } });
    const privateArtifactRoot = join(root, 'artifacts');
    await mkdir(privateArtifactRoot, { mode: 0o700 });
    const options = { operationId: 'development', application: 'native-protected-input',
      entrypoint: resolve('packages/server/test/fixtures/local-native-protected-credential-app.ts'), compositionName: 'composition',
      profile: 'local', privateArtifactRoot, releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: { NEUTRAL_POSTGRES_CONTEXT: 'inert-daemon', NEUTRAL_RECORD_ENDPOINT: 'https://records.invalid/', NEUTRAL_RECORD_PARTITION: 'neutral-partition' },
      genericSupervisorRecordPaths: [join(root, 'legacy.json')] };
    issuer = createApiLocalNativeCompilerIssuer({ ...options, environment: 'fresh' });
    const issued = await issuer.issue('development');
    const workloads = issued?.compilerExecution?.workloads;
    if (!workloads) throw new Error('Missing actual protected-input workloads');
    expect(issuer.protectedCredentialStatus()).toEqual([{ reference: source.reference, state: 'pending' }]);
    await expect(issuer.prepareApplicationStart(workloads)).rejects.toThrow('LOCAL_PRIVATE_CREDENTIAL_SOURCE_PENDING');
    issuer.bindProtectedCredentialSources([source]);
    expect(issuer.protectedCredentialStatus()).toEqual([{ reference: source.reference, state: 'bound' }]);
    await issuer.prepareApplicationStart(workloads);
    expect(isApiCompilerIssuedLocalWorkloads(workloads)).toBe(true);
    const process = workloads.processes.find(value => value.artifact.role === 'http');
    if (!process) throw new Error('Missing original HTTP receiver');
    expect(process.privateCredentials).toEqual([expect.objectContaining({ aliases: ['accessToken'] })]);
    expect(JSON.stringify(issued)).not.toContain('neutral-private-byte-value');
    expect(process.props.environmentNames).not.toContain('accessToken');
    expect(process.configuration).toEqual(expect.arrayContaining([
      expect.objectContaining({ environmentName: 'NEUTRAL_RECORD_ENABLED', value: 'false', delivery: 'privateFile' }),
    ]));
    expect(workloads.connections.some(connection => connection.workloadIdentity === process.nodeId)).toBe(true);
    expect((await issuer.issue('development'))?.compilerExecution?.workloads).toBe(workloads);
    const generated = gunzipSync(await readFile(join(dirname(process.artifact.source), 'http.generated.ts.gz'))).toString('utf8');
    expect(generated).toContain('requiredNativePrivateProviderCredential');
    expect(generated).not.toContain(source.identity.path);
    expect(generated).not.toContain('neutral-private-byte-value');
    expect(generated).toContain('createPrivateProviderPostgresFromEnvironment');
    expect(generated).toContain('privateProviderConfigurationFromFile');
    expect(generated).not.toContain('process.env.accessToken');
    await writeFile(path, 'changed-private-input');
    expect((await issuer.issue('development'))?.compilerExecution?.workloads).toBe(workloads);
    await expect(issuer.prepareApplicationStart(workloads)).rejects.toThrow('LOCAL_PRIVATE_CREDENTIAL_SOURCE_CHANGED');
  } finally {
    await issuer?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
