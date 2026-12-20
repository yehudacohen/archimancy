import { expect, it } from 'vitest';
import { exactApplicationLocalPostgresMounts } from '../src/local-postgres-docker-authority.js';
import { applicationLocalPostgresResourceProps, retainedLocalPostgresCommand } from '../src/local-postgres-resources.js';
import { applicationLocalPrivateMountPlacement } from '../src/local-private-mounts.js';

const input = {
  implementationId: 'provider.database.primary', context: 'owned-local-engine',
  containerName: 'qualified-postgres', volumeName: 'qualified-postgres-data',
  image: `postgres:17-alpine@sha256:${'a'.repeat(64)}`, port: 23451, maxConnections: 40,
  credentialFile: '/private/owned/postgres-password',
  runtimeBootstrap: { credentialFile: '/private/owned/runtime-password', scriptFile: '/private/owned/10-runtime.sh' },
};

const { maxConnections: _capacity, ...withoutCapacity } = input;

it('keeps macOS container plans exactly as they were: direct binds and the plain command', () => {
  const props = applicationLocalPostgresResourceProps(input, { host: 'darwin' }).container;
  expect(props.volumes).toEqual([
    { hostPath: 'qualified-postgres-data', containerPath: '/var/lib/postgresql/data' },
    { hostPath: input.credentialFile, containerPath: '/run/archimancy/postgres-password', readOnly: true },
    { hostPath: input.runtimeBootstrap.credentialFile, containerPath: '/run/archimancy/runtime-password', readOnly: true },
    { hostPath: input.runtimeBootstrap.scriptFile, containerPath: '/docker-entrypoint-initdb.d/10-archimancy-runtime.sh', readOnly: true },
  ]);
  expect(props.command).toEqual(['postgres', '-c', 'max_connections=40']);
  expect(applicationLocalPostgresResourceProps(input, { host: 'darwin', reopen: true }).container.command)
    .toEqual(retainedLocalPostgresCommand(['postgres', '-c', 'max_connections=40']));
  const withoutCapacityProps = applicationLocalPostgresResourceProps(withoutCapacity, { host: 'darwin' }).container;
  expect(withoutCapacityProps.command).toEqual(['postgres', '-c', 'max_connections=500']);
});

it('on Linux stages private files read-only and installs them for the image user at start', () => {
  const props = applicationLocalPostgresResourceProps(input, { host: 'linux' }).container;
  expect(props.volumes).toEqual([
    { hostPath: 'qualified-postgres-data', containerPath: '/var/lib/postgresql/data' },
    { hostPath: input.credentialFile, containerPath: '/run/archimancy-private/0', readOnly: true },
    { hostPath: input.runtimeBootstrap.credentialFile, containerPath: '/run/archimancy-private/1', readOnly: true },
    { hostPath: input.runtimeBootstrap.scriptFile, containerPath: '/run/archimancy-private/2', readOnly: true },
  ]);
  const [shell, flags, scriptText, name, ...rest] = props.command ?? [];
  const script = scriptText ?? '';
  expect([shell, flags, name]).toEqual(['sh', '-ec', 'archimancy-private-postgres']);
  expect(rest).toEqual(['postgres', '-c', 'max_connections=40']);
  expect(script).toContain('install -o postgres -g postgres -m 0400 /run/archimancy-private/0 /run/archimancy/postgres-password');
  expect(script).toContain('install -o postgres -g postgres -m 0400 /run/archimancy-private/2 /docker-entrypoint-initdb.d/10-archimancy-runtime.sh');
  expect(script.endsWith('exec docker-entrypoint.sh "$@"')).toBe(true);
  // Credential paths and the environment contract the image reads are unchanged.
  expect(props.environment?.POSTGRES_PASSWORD_FILE).toBe('/run/archimancy/postgres-password');
  expect(JSON.stringify(props)).not.toMatch(/0644|0o644|chmod/u);
});

it('on Linux a reopened data directory is still checked before the image starts', () => {
  const props = applicationLocalPostgresResourceProps(input, { host: 'linux', reopen: true }).container;
  const [, , script, , ...rest] = props.command ?? [];
  expect(script).toContain('test -s "$PGDATA/PG_VERSION"; exec docker-entrypoint.sh postgres "$@"');
  expect(rest).toEqual(['-c', 'max_connections=40']);
  const bare = applicationLocalPostgresResourceProps(withoutCapacity, { host: 'linux' }).container.command;
  expect(bare?.slice(3)).toEqual(['archimancy-private-postgres', 'postgres', '-c', 'max_connections=500']);
});

it('the exact mount check follows the host placement', () => {
  const mounts = (host: string) => (applicationLocalPostgresResourceProps(input, { host }).container.volumes ?? []).map(volume =>
    volume.containerPath === '/var/lib/postgresql/data'
      ? { Type: 'volume', Name: input.volumeName, Destination: volume.containerPath, RW: true }
      : { Type: 'bind', Source: volume.hostPath, Destination: volume.containerPath, RW: false });
  expect(exactApplicationLocalPostgresMounts(mounts('linux'), input, 'linux')).toBe(true);
  expect(exactApplicationLocalPostgresMounts(mounts('darwin'), input, 'darwin')).toBe(true);
  expect(exactApplicationLocalPostgresMounts(mounts('darwin'), input, 'linux')).toBe(false);
  expect(exactApplicationLocalPostgresMounts(mounts('linux'), input, 'darwin')).toBe(false);
});

it('refuses destinations and readers that could change the install step', () => {
  const reader = { user: 'service' };
  for (const containerPath of ['relative', '/a b', '/a;rm', '/a/../b', "/a'b"]) {
    expect(() => applicationLocalPrivateMountPlacement([{ hostPath: '/h/f', containerPath }], reader, 'linux')).toThrow(TypeError);
  }
  expect(() => applicationLocalPrivateMountPlacement([{ hostPath: '/h/f', containerPath: '/a' }], { user: 'x; id' }, 'linux')).toThrow(TypeError);
  expect(() => applicationLocalPrivateMountPlacement([{ hostPath: '/h/a', containerPath: '/a' }, { hostPath: '/h/b', containerPath: '/a' }], reader, 'linux')).toThrow(TypeError);
  expect(applicationLocalPrivateMountPlacement([], reader, 'linux')).toEqual({ volumes: [] });
});
