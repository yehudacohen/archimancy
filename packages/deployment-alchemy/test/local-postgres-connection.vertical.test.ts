import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Redacted from 'effect/Redacted';
import * as publicApi from '@archimancy/deployment-alchemy/local-postgres';
import { expect, it } from 'vitest';
import { createApplicationLocalPostgresArtifacts } from '../src/local-postgres-artifacts.js';
import { applicationPostgresRoleNames } from '@archimancy/operations/postgres-privileged-setup';
import { applicationLocalPostgresRuntimeBindingCapability, applicationLocalPostgresRuntimeConnection, observeApplicationLocalPostgresRestrictedRuntime } from '../src/local-postgres-connection.js';

const { runtimeRole } = applicationPostgresRoleNames('neutral-app', 'dev');
import { assertCredentialSafeState } from '../src/state-credential-guard.js';

it('projects only the runtime account, encodes reserved characters and refuses state persistence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-pg-connection-'));
  try {
    const artifactDirectory = join(root, 'database');
    const artifacts = await createApplicationLocalPostgresArtifacts(artifactDirectory, runtimeRole);
    const administrator = await readFile(artifacts.credentialFile, 'utf8');
    const password = 'fixture:@/ password?with#delimiters%';
    await writeFile(artifacts.runtimeBootstrap.credentialFile, password);
    const { role, connection } = await applicationLocalPostgresRuntimeConnection({ artifactDirectory, hostname: '127.0.0.1', port: 23451 });
    const url = new URL(Redacted.value(connection));
    // The runtime role is the one the database was created with.
    expect(role).toBe(runtimeRole);
    expect(url.username).toBe(runtimeRole);
    expect(decodeURIComponent(url.password)).toBe(password);
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.port).toBe('23451');
    expect(url.pathname).toBe('/archimancy');
    expect(Redacted.value(connection)).not.toContain(administrator);
    expect(JSON.stringify(connection)).not.toContain(password);
    expect(() => assertCredentialSafeState({ connection })).toThrow('named credential binding');
    await expect(applicationLocalPostgresRuntimeConnection({ artifactDirectory, hostname: '127.0.0.1', port: 0 })).rejects.toThrow('could not be admitted');
    await writeFile(artifacts.runtimeBootstrap.credentialFile, 'invalid\0credential');
    await expect(applicationLocalPostgresRuntimeConnection({ artifactDirectory, hostname: '127.0.0.1', port: 23451 })).rejects.toThrow('could not be admitted');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('public local-postgres subpath cannot return or serialize credential URL through a caller callback', async () => {
  expect(Reflect.get(publicApi, 'withApplicationLocalPostgresRuntimeConnection')).toBeUndefined();
  expect(Reflect.get(publicApi, 'applicationLocalPostgresRuntimeConnection')).toBeUndefined();
  expect(typeof publicApi.observeApplicationLocalPostgresRestrictedRuntime).toBe('function');
  const root = await mkdtemp(join(tmpdir(), 'native-pg-public-connection-'));
  try {
    const artifactDirectory = join(root, 'database');
    const artifacts = await createApplicationLocalPostgresArtifacts(artifactDirectory, runtimeRole);
    const password = 'nonpublic-test-password';
    await writeFile(artifacts.runtimeBootstrap.credentialFile, password);
    const rejection = await observeApplicationLocalPostgresRestrictedRuntime({ artifactDirectory,
      hostname: '127.0.0.1', port: 0 }).catch((error: unknown) => error);
    expect(String(rejection)).toContain('could not be admitted');
    expect(JSON.stringify(rejection)).not.toContain(password);
    expect(String(rejection)).not.toContain('postgresql://');
    expect(JSON.stringify(Object.keys(publicApi))).not.toContain(password);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('retains the validated endpoint while asynchronous credential admission is pending', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-pg-connection-capture-'));
  try {
    const artifactDirectory = join(root, 'database');
    await createApplicationLocalPostgresArtifacts(artifactDirectory, runtimeRole);
    const input: Parameters<typeof applicationLocalPostgresRuntimeConnection>[0] = {
      artifactDirectory, hostname: '127.0.0.1', port: 23451,
    };
    const pending = applicationLocalPostgresRuntimeConnection(input);
    Reflect.set(input, 'hostname', 'unapproved.example');
    Reflect.set(input, 'port', 23452);
    Reflect.set(input, 'artifactDirectory', join(root, 'unapproved'));
    const url = new URL(Redacted.value((await pending).connection));
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.port).toBe('23451');
    expect(url.username).toBe(runtimeRole);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps the admitted runtime value non-enumerable and captures its endpoint once', () => {
  const input: Parameters<typeof applicationLocalPostgresRuntimeBindingCapability>[0] = {
    hostname: '127.0.0.1', port: 23451, role: runtimeRole,
    connection: Redacted.make(`postgresql://${runtimeRole}:private@127.0.0.1:23451/archimancy`),
  };
  const capability = applicationLocalPostgresRuntimeBindingCapability(input);
  Reflect.set(input, 'hostname', 'host.docker.internal');
  Reflect.set(input, 'port', 23452);
  expect(capability.endpoint).toEqual({ protocol: 'postgresql', hostname: '127.0.0.1', port: 23451 });
  expect(capability.environmentValue()).toContain(`${runtimeRole}:private`);
  expect(capability.role).toBe(runtimeRole);
  expect(Object.keys(capability)).not.toContain('environmentValue');
  expect(Object.getOwnPropertyDescriptor(capability, 'environmentValue')).toMatchObject({
    enumerable: false, configurable: false, writable: false,
  });
  expect(JSON.stringify(capability)).not.toContain('private');
  expect(Object.isFrozen(capability)).toBe(true);
  expect(Object.isFrozen(capability.endpoint)).toBe(true);
});
