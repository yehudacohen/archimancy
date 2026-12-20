// Real API compilation of an application-owned (in-process) provider that declares typed, non-secret
// config.env values on its private runtime: resolved at compile from the host configuration, delivered
// through the private configuration file, validated by declared type, never treated as a secret.
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { createApiLocalNativeCompilerIssuer, isApiCompilerIssuedLocalWorkloads } from '../src/local-native-compiler-issuer.js';

const origin = 'https://return.example.invalid/', bucket = 'neutral-record-bucket';

it('compiles an application provider with typed configuration on Local and refuses a missing or mistyped value by name', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-application-configuration-')));
  const issuers: ReturnType<typeof createApiLocalNativeCompilerIssuer>[] = [];
  try {
    const open = async (name: string, configurationEnvironment: Record<string, string>) => {
      const privateArtifactRoot = join(root, name, 'artifacts');
      await mkdir(privateArtifactRoot, { recursive: true, mode: 0o700 });
      const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'native-application-configuration',
        entrypoint: resolve('packages/server/test/fixtures/local-native-application-configuration-app.ts'), compositionName: 'composition',
        profile: 'local', privateArtifactRoot, releasedSnapshotRoot: join(root, name, 'released'),
        configurationEnvironment: { NEUTRAL_POSTGRES_CONTEXT: 'inert-daemon', ...configurationEnvironment },
        genericSupervisorRecordPaths: [join(root, name, 'legacy.json')], environment: 'fresh' });
      issuers.push(issuer);
      return issuer;
    };
    const issuer = await open('ok', { NEUTRAL_RECORD_ORIGIN: origin, NEUTRAL_RECORD_BUCKET: bucket });
    const issued = await issuer.issue('development');
    const workloads = issued?.compilerExecution?.workloads;
    if (!workloads) throw new Error('Missing application configuration workloads');
    expect(isApiCompilerIssuedLocalWorkloads(workloads)).toBe(true);
    const process = workloads.processes.find(value => value.artifact.role === 'http');
    if (!process) throw new Error('Missing HTTP workload');
    // Non-secret scalar configuration is delivered by the private file, with no credential proof.
    expect(process.privateCredentials).toBeUndefined();
    expect(process.configuration?.map(row => [row.environmentName, row.valueType, row.delivery])).toEqual([
      ['NEUTRAL_RECORD_BUCKET', 'string', 'privateFile'], ['NEUTRAL_RECORD_ORIGIN', 'url', 'privateFile']]);
    const generated = gunzipSync(await readFile(join(dirname(process.artifact.source), 'http.generated.ts.gz'))).toString('utf8');
    expect(generated).toContain('privateProviderConfigurationFromFile');
    // The unset optional values reach the constructor as undefined, not as an environment read.
    expect(generated).toMatch(/"directory": undefined/u);
    expect(generated).toMatch(/"callback": undefined/u);
    for (const value of [origin, bucket]) expect(generated).not.toContain(value);
    expect(await readdir(join(root, 'ok'), { recursive: true })).toEqual(expect.arrayContaining([expect.stringMatching(/private-configuration/u)]));

    const missing = await open('missing', { NEUTRAL_RECORD_BUCKET: bucket });
    await expect(missing.issue('development')).rejects.toThrow('LOCAL_PRIVATE_CONFIGURATION_SOURCE_UNRESOLVED');
    await expect(missing.issue('development')).rejects.toThrow('NEUTRAL_RECORD_ORIGIN');
    const mistyped = await open('mistyped', { NEUTRAL_RECORD_ORIGIN: origin, NEUTRAL_RECORD_BUCKET: bucket, NEUTRAL_RECORD_CALLBACK: 'not-a-neutral-url' });
    await expect(mistyped.issue('development')).rejects.toThrow('NEUTRAL_RECORD_CALLBACK');
    await expect(mistyped.issue('development')).rejects.not.toThrow('not-a-neutral-url');
  } finally {
    for (const issuer of issuers) await issuer.close();
    await rm(root, { recursive: true, force: true });
  }
}, 180_000);
