// typecast-file-boundary: Invalid runtime values test rejection before native resource declaration.
import { chmod, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';
import { localPostgresBootstrapScript } from '../src/local-postgres-bootstrap.js';
import {
  applicationLocalPostgresResourcePlan,
  applicationLocalPostgresResourceProps,
  applicationLocalPostgresResources,
  applicationLocalPostgresResourcesFromPlan,
  DEFAULT_LOCAL_POSTGRES_MAX_CONNECTIONS,
  retainedLocalPostgresCommand,
} from '../src/local-postgres-resources.js';
import { applicationAlchemyStateService } from '../src/state.js';

const input = {
  implementationId: 'provider.database.primary', context: 'owned-local-engine',
  containerName: 'qualified-postgres', volumeName: 'qualified-postgres-data',
  image: `postgres:17-alpine@sha256:${'a'.repeat(64)}`, port: 23451,
  credentialFile: '/private/owned-postgres-secret/password',
};

it('uses native Docker props with exact physical identity, loopback ports, and credential references', () => {
  const props = applicationLocalPostgresResourceProps(input, { host: 'darwin' });
  expect(props.volume).toEqual({ context: input.context, name: input.volumeName, driver: 'local' });
  expect(props.container.ports).toEqual([{ external: '127.0.0.1:23451', internal: 5432, protocol: 'tcp' }]);
  expect(props.container.volumes).toEqual([
    { hostPath: input.volumeName, containerPath: '/var/lib/postgresql/data' },
    { hostPath: input.credentialFile, containerPath: '/run/archimancy/postgres-password', readOnly: true },
  ]);
  expect(props.container.environment?.POSTGRES_PASSWORD_FILE).toBe('/run/archimancy/postgres-password');
  expect(props.container.environment?.POSTGRES_INITDB_ARGS).toBe('--auth-host=scram-sha-256');
  expect(props.container.environment).not.toHaveProperty('POSTGRES_PASSWORD');
  expect(JSON.stringify(props)).not.toContain('controlled-fixture-password');
  expect(props.container).toMatchObject({ context: input.context, name: input.containerName, image: input.image,
    start: true, restart: 'no', removeOnExit: false });
});

it('rejects ambiguous context, unfixed image, unreserved port and plaintext before declaring effects', () => {
  for (const invalid of [{ context: '' }, { image: 'postgres:17-alpine' }, { port: 0 }, { port: 65536 },
    { credentialFile: undefined as never }, { credentialFile: 'relative-secret' }, { containerName: 'invalid:name' }, { volumeName: '/ambient/host/path' }]) {
    expect(() => applicationLocalPostgresResources({ ...input, ...invalid })).toThrow(TypeError);
  }
});

it('persists native props without weakening the Alchemy state credential guard', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-local-props-state-'));
  try {
    const service = applicationAlchemyStateService({ root });
    await Effect.runPromise(service.setOutput({ stack: 'local-postgres', stage: 'test',
      value: applicationLocalPostgresResourceProps(input),
    }));
    const files = await readdir(root, { recursive: true });
    const stateFile = files.find(file => file.endsWith('__stack_output__.json'));
    if (!stateFile) throw new Error('Missing persisted props');
    const persisted = await readFile(join(root, stateFile), 'utf8');
    expect(persisted).toContain('POSTGRES_PASSWORD_FILE');
    expect(persisted).not.toContain('__redacted__');
    await expect(Effect.runPromise(service.setOutput({ stack: 'local-postgres', stage: 'test',
      value: { credential: { __redacted__: 'controlled-fixture-password' } },
    }))).rejects.toThrow('named credential binding');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects exposed files and symbolic links before any Alchemy resource declaration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-local-private-file-'));
  try {
    const file = join(root, 'exposed');
    await writeFile(file, 'controlled-fixture-password', { mode: 0o644 });
    await chmod(file, 0o644); // Deliberately override the test process private umask.
    await expect(Effect.runPromise(applicationLocalPostgresResources({ ...input, credentialFile: file }) as never))
      .rejects.toThrow('owned private file');
    const target = join(root, 'private');
    await writeFile(target, 'controlled-fixture-password', { mode: 0o600 });
    const link = join(root, 'link');
    await symlink(target, link);
    await expect(Effect.runPromise(applicationLocalPostgresResources({ ...input, credentialFile: link }) as never))
      .rejects.toThrow('owned private file');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('applies a safe default server capacity, preserves explicit capacity, and rejects invalid capacity before native effects', () => {
  expect(DEFAULT_LOCAL_POSTGRES_MAX_CONNECTIONS).toBe(500);
  expect(applicationLocalPostgresResourceProps(input).container.networks).toEqual([{ name: 'bridge' }]);
  expect(applicationLocalPostgresResourceProps(input, { host: 'darwin' }).container.command)
    .toEqual(['postgres', '-c', 'max_connections=500']);
  expect(applicationLocalPostgresResourceProps(input, { host: 'darwin', reopen: true }).container.command)
    .toEqual(retainedLocalPostgresCommand(['postgres', '-c', 'max_connections=500']));
  expect(applicationLocalPostgresResourceProps({ ...input, maxConnections: 240 }, { host: 'darwin' }).container.command)
    .toEqual(['postgres', '-c', 'max_connections=240']);
  for (const maxConnections of [0, 3, 262144, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => applicationLocalPostgresResources({ ...input, maxConnections }))
      .toThrow('maxConnections');
  }
});

it('mounts only private runtime credential and fixed initialization script references', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-bootstrap-script-'));
  try {
    const credentialFile = join(root, 'admin');
    const runtimeBootstrap = { credentialFile: join(root, 'runtime'), scriptFile: join(root, 'bootstrap.sh') };
    await writeFile(credentialFile, 'fixture-admin', { mode: 0o600 });
    await writeFile(runtimeBootstrap.credentialFile, 'fixture-runtime', { mode: 0o600 });
    await writeFile(runtimeBootstrap.scriptFile, `${localPostgresBootstrapScript('archimancy_runtime')}\necho changed\n`, { mode: 0o600 });
    const props = applicationLocalPostgresResourceProps({ ...input, credentialFile, runtimeBootstrap }, { host: 'darwin' });
    expect(props.container.volumes).toContainEqual({ hostPath: runtimeBootstrap.credentialFile, containerPath: '/run/archimancy/runtime-password', readOnly: true });
    expect(JSON.stringify(props)).not.toContain('fixture-runtime');
    expect(() => applicationLocalPostgresResources({ ...input, credentialFile, runtimeBootstrap: { ...runtimeBootstrap, credentialFile } })).toThrow('separate files');
    await expect(Effect.runPromise(applicationLocalPostgresResources({ ...input, credentialFile, runtimeBootstrap }) as never)).rejects.toThrow('owned private file');
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('plans the native volume and container with an explicit retained data dependency', () => {
  const plan = applicationLocalPostgresResourcePlan(input);
  expect(plan.nodes.map(({ id, spec, lifecycle }) => ({ id, type: spec.resourceType, lifecycle }))).toEqual([
    { id: 'provider.database.primary.data', type: 'alchemy/Docker/Volume',
      lifecycle: { ownership: 'application', deletion: 'retain', adoption: 'createOnly' } },
    { id: 'provider.database.primary.container', type: 'alchemy/Docker/Container',
      lifecycle: { ownership: 'application', deletion: 'delete', adoption: 'createOnly' } },
  ]);
  expect(plan.edges).toEqual([{
    from: 'provider.database.primary.data', to: 'provider.database.primary.container',
    relationship: 'requiresOutput', output: 'name',
  }]);
  expect(plan.nodes[1].inputs.dataVolume).toEqual({
    kind: 'output', nodeId: plan.nodes[0].id, output: 'name',
    sensitivity: 'public', persistence: 'state',
  });
  expect(plan.nodes[0].scope).toEqual(plan.nodes[1].scope);
  expect(plan).toEqual(applicationLocalPostgresResourcePlan({ ...input }));
  const resized = applicationLocalPostgresResourcePlan({ ...input, maxConnections: 240 });
  expect(resized.nodes.map(({ id }) => id)).toEqual(plan.nodes.map(({ id }) => id));
  expect(resized.nodes[0]).toEqual(plan.nodes[0]);
  expect(resized.nodes[1].configurationDigest).not.toEqual(plan.nodes[1].configurationDigest);
  const moved = applicationLocalPostgresResourcePlan({ ...input, context: 'different-owned-engine' });
  expect(moved.nodes[0].scope.connectionDigest).not.toEqual(plan.nodes[0].scope.connectionDigest);
  expect(JSON.stringify(plan)).not.toContain('target');
});

it('captures credential references before asynchronous resource admission', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-native-admission-snapshot-'));
  try {
    const valid = join(root, 'private');
    await writeFile(valid, 'fixture-only', { mode: 0o600 });
    const mutable = { ...input, credentialFile: join(root, 'missing') };
    const resources = applicationLocalPostgresResources(mutable);
    mutable.credentialFile = valid;
    // The missing originally supplied file must still fail, before Alchemy
    // resource declaration; mutation cannot switch to a different credential.
    await expect(Effect.runPromise(resources as never)).rejects.toThrow('owned private file');
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('rejects altered native contribution policies, claims and dependencies before effects', () => {
  const plan = applicationLocalPostgresResourcePlan(input);
  const variants: Parameters<typeof applicationLocalPostgresResourcesFromPlan>[0][] = [
    { ...plan, edges: [] },
    { ...plan, physicalClaims: [] },
    { ...plan, compositionFragments: [{ id: 'unexpected-kubernetes-fragment' }] },
    { ...plan, nodes: [{ ...plan.nodes[0], lifecycle: { ...plan.nodes[0].lifecycle, deletion: 'delete' } }, plan.nodes[1]] },
    { ...plan, nodes: [{ ...plan.nodes[0], scope: { connectionDigest: `sha256:${'f'.repeat(64)}` } }, plan.nodes[1]] },
    { ...plan, nodes: [...plan.nodes, plan.nodes[0]] },
  ];
  for (const altered of variants) {
    expect(() => applicationLocalPostgresResourcesFromPlan(altered)).toThrow('Local PostgreSQL contribution');
  }
});

it('consumes a native physical contribution without a global target or TypeKro root', async () => {
  const plan = applicationLocalPostgresResourcePlan(input);
  const declaration = applicationLocalPostgresResourcesFromPlan({ ...plan, compositionFragments: [] });
  // A valid plan reaches the existing private-file admission gate. No engine
  // effect is allowed with this deliberately absent fixture credential.
  await expect(Effect.runPromise(declaration as never)).rejects.toThrow('owned private file');
});
