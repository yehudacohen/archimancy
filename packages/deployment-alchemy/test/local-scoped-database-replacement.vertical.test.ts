// typecast-file-boundary: The inert Docker service implements only the leaves the
// maintained PostgreSQL providers use. The fenced execution, Alchemy state,
// process provider, migration executor and two PostgreSQL servers are real.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { applicationRuntimeArtifactId, digestApplicationDeploymentValue, type ApplicationLocalRuntimeWorkloadContract,
  type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { Docker } from 'alchemy/Docker/Docker';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import * as Effect from 'effect/Effect';
import { PlatformError, SystemError } from 'effect/PlatformError';
import { ExitCode } from 'effect/unstable/process/ChildProcessSpawner';
import postgres from 'postgres';
import { expect, it, vi } from 'vitest';
import { createApplicationAssemblyProfileCatalog } from '../../archimancy/src/application-assembly-profiles.js';
import { app, applicationGraphFor, Database, EventLog, TransactionalDatabase } from '../../archimancy/src/index.js';
import { applicationPostgresMigrationArtifactRequirement } from '../../compiler/src/application-migrations/artifact.js';
import { emitGeneratedApplicationMigrations } from '../../compiler/src/application-migrations/index.js';
import { applicationMigrationAdoptionHistorySql, applicationMigrationHistorySql } from '../../compiler/src/application-migrations/script.js';
import { applicationDeploymentGraphForImplementationPlan } from '../../deployment-compiler/src/implementation-plan-graph.js';
import { compileApplicationImplementationExecutionRequirements } from '../../deployment-compiler/src/implementation-contributions.js';
import { compileLocalRuntimeWorkloadContributions } from '../../deployment-compiler/src/local-runtime-workload-contributions.js';
import { issueSelectedApplicationImplementationExecution } from '../../deployment-compiler/src/selected-implementation-execution.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { applicationLocalPostgresContributor } from '../src/local-postgres-contributor.js';
import { type ApplicationLocalAlchemyApplicationRuntime, applicationLocalRolledBackProcesses,
  withApplicationLocalPostgresAlchemyApplication } from '../src/local-postgres-fenced-execution.js';
import type { ApplicationAtomicLeaseClaim, openApplicationAtomicLeaseStore } from '../src/atomic-lease-store.js';

const postgresBinaries = process.env.ARCHIMANCY_E2E_POSTGRES_BIN;
const run = promisify(execFile);
type Inspect = Docker.Container & { State: Docker.Container['State'] & { Running: boolean }; Mounts?: { Type: string; Name: string }[] };
type Store = Awaited<ReturnType<typeof openApplicationAtomicLeaseStore>>;

const seams = vi.hoisted(() => ({
  service: undefined as Docker['Service'] | undefined,
  command: undefined as ((context: string, args: readonly string[]) => Promise<string>) | undefined,
  /** Connection to each real server by its loopback port. */
  servers: new Map<number, { readonly admin: ReturnType<typeof postgres> }>(),
  /** The initial migration is inert; the ledgers are seeded on the real servers. */
  inertMigration: true,
  /** Called before each real migration transaction with the fenced flag. */
  beforeMigration: undefined as ((fenced: boolean, consumersFenced: boolean) => void) | undefined,
  active: undefined as { store: Store; claim: ApplicationAtomicLeaseClaim } | undefined,
}));
vi.mock('alchemy/Docker/Docker', async importOriginal => {
  const actual = await importOriginal<typeof import('alchemy/Docker/Docker')>();
  // static-import-exception: These factories execute before ordinary imports.
  const layer = await import('effect/Layer');
  // static-import-exception: The inert service is selected when its real layer is built.
  const effect = await import('effect/Effect');
  return { ...actual, DockerLive: layer.effect(actual.Docker, effect.sync(() => {
    if (!seams.service) throw new Error('Missing inert Docker service'); return seams.service;
  })) };
});
vi.mock('alchemy/AlchemyContext', async importOriginal => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Context facade only; real providers, state and root are retained.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, { dotAlchemy: 'neutral-scoped-replacement', dev: false, adopt: false }) };
});
vi.mock('../src/local-postgres-docker-authority.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-postgres-docker-authority.js')>();
  const read: typeof actual.applicationLocalPostgresDockerObservationCommand = async (context, args) => {
    if (!seams.command) throw new Error('Missing inert physical transport'); return seams.command(context, args);
  };
  return { ...actual, applicationLocalPostgresDockerObservationCommand: read,
    observeApplicationLocalPostgresDockerAuthorities: (resources: Parameters<typeof actual.observeApplicationLocalPostgresDockerAuthorities>[0],
      retained: Parameters<typeof actual.observeApplicationLocalPostgresDockerAuthorities>[1], command?: typeof read) =>
      actual.observeApplicationLocalPostgresDockerAuthorities(resources, retained, command ?? read),
    observeApplicationLocalPostgresDockerReconciliationAuthorities: (resources: Parameters<typeof actual.observeApplicationLocalPostgresDockerReconciliationAuthorities>[0],
      retained: Parameters<typeof actual.observeApplicationLocalPostgresDockerReconciliationAuthorities>[1], command?: typeof read) =>
      actual.observeApplicationLocalPostgresDockerReconciliationAuthorities(resources, retained, command ?? read) };
});
vi.mock('../src/postgres-retained-migration-executor.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/postgres-retained-migration-executor.js')>();
  const reconcile: typeof actual.reconcileApplicationLocalPostgresMigrationDeployment = input => {
    if (!input.additive) {
      if (!seams.inertMigration) throw new Error('Unexpected migration convergence');
      return Promise.resolve({ artifactId: input.artifact.id, executed: 'none', ready: true });
    }
    seams.beforeMigration?.(input.additive.fenced !== undefined, input.consumersFenced === true);
    return actual.reconcileApplicationLocalPostgresMigrationDeployment(input);
  };
  return { ...actual, reconcileApplicationLocalPostgresMigrationDeployment: reconcile };
});
// Privileged setup and workload grants run psql inside the container.
vi.mock('../src/postgres-retained-migration-psql.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/postgres-retained-migration-psql.js')>(),
  executeApplicationLocalPostgresPrivilegedSetupPsql: async () => {},
}));
vi.mock('../src/local-postgres-network.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-postgres-network.js')>();
  return { ...actual, ensureApplicationLocalPostgresNetwork: (input: Parameters<typeof actual.ensureApplicationLocalPostgresNetwork>[0],
    _command: unknown, current: () => Promise<void>) => actual.ensureApplicationLocalPostgresNetwork(input,
      args => { if (!seams.command) throw new Error('Missing inert CLI'); return seams.command(input.context, args); }, current) };
});
// The generated runtime role logs in to the real server on the binding's port.
vi.mock('../src/local-postgres-connection.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-postgres-connection.js')>();
  const observe: typeof actual.observeApplicationLocalPostgresRestrictedRuntime = async input => {
    const connection = await actual.applicationLocalPostgresRuntimeConnection(input);
    const server = seams.servers.get(input.port);
    if (!server) throw new Error('Missing neutral server');
    const [existing] = await server.admin`SELECT 1 AS present FROM pg_roles WHERE rolname = ${connection.role}`;
    if (!existing) await server.admin`CREATE ROLE ${server.admin(connection.role)} LOGIN SUPERUSER`;
    return actual.applicationLocalPostgresRuntimeBindingCapability({ ...input, ...connection });
  };
  return { ...actual, observeApplicationLocalPostgresRestrictedRuntime: observe, assertApplicationLocalPostgresWorkloadRole: async () => {} };
});
vi.mock('../src/atomic-lease-store.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/atomic-lease-store.js')>();
  return { ...actual, async openApplicationAtomicLeaseStore(root: string) {
    const store = await actual.openApplicationAtomicLeaseStore(root);
    return { ...store, async commitRecord(claim: ApplicationAtomicLeaseClaim, input: Parameters<Store['commitRecord']>[1]) {
      seams.active = { store, claim };
      return store.commitRecord(claim, input);
    } };
  } };
});

const output = (stdout = '') => ({ stdout, stderr: '', exitCode: ExitCode(0) });
const missing = () => new PlatformError(new SystemError({ _tag: 'NotFound', module: 'Docker', method: 'inspect' }));
const scopes = ['alpha', 'beta'] as const;
type Scope = typeof scopes[number];

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing port');
  await new Promise<void>((resolve, reject) => server.close(cause => cause ? reject(cause) : resolve()));
  return address.port;
}

async function startServer(root: string, binaries: string) {
  const data = join(root, 'pgdata'), port = await freePort();
  const pg = (name: string, args: string[]) => run(join(binaries, name), args, { timeout: 30_000, env: { PATH: binaries, LC_ALL: 'C' } });
  await pg('initdb', ['-D', data, '--username=postgres', '--auth=trust', '--no-locale', '--encoding=UTF8']);
  await pg('pg_ctl', ['-D', data, '-l', join(root, 'postgres.log'), '-o', `-h 127.0.0.1 -k '' -p ${port}`, '-w', 'start']);
  const system = postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, onnotice: () => {} });
  try { await system`CREATE DATABASE archimancy`; } finally { await system.end(); }
  const admin = postgres({ host: '127.0.0.1', port, database: 'archimancy', user: 'postgres', max: 1, onnotice: () => {} });
  return { port, admin, async close() { try { await admin.end(); } finally { await pg('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']); } } };
}

async function fixture(root: string, servers: Readonly<Record<Scope, Awaited<ReturnType<typeof startServer>>>>) {
  const image = `registry.invalid/postgres@sha256:${'a'.repeat(64)}`;
  const application = app('neutral-scoped-replacement');
  const events = EventLog.jetStream({ provision: false, name: 'neutral-scoped-events', namespace: 'neutral-system' });
  // Model commands name an event log; this fixture neither creates nor reads it.
  application.provide(EventLog, events);
  const databases = scopes.map(scope => {
    const implementation = Database.postgres.local({ context: `${scope}-daemon`, image,
      physical: { port: servers[scope].port, containerName: `neutral-${scope}-db`, volumeName: `neutral-${scope}-data` } });
    const requirement = TransactionalDatabase.named(scope);
    const provider = application.provide(requirement, implementation);
    // Each generation is a separate source checkout, as a prepared install is.
    const migrations = `./${scope}-migrations`;
    const records = pgTable(`${scope}_records`, { id: text('id').primaryKey(), note: text('note') });
    const database = application.database.bind(scope, { provider, schema: { records }, migrations: { path: migrations } });
    const Model = application.model(records, { name: `${scope[0]?.toUpperCase()}${scope.slice(1)}Record`, database });
    const read = application.query(`${scope}.read.v1`, { input: type({}), output: Model.schema.select.array(), database, reads: [Model],
      authorize: () => true, run: async ({ context }) => context.database(database).select().from(Model) });
    application.gateway(`${scope}-records`, { queries: [read], deployment: { namespace: 'neutral-system',
      cursorSecret: { name: `neutral-${scope}-cursor`, key: 'key' },
      authenticate: async () => { throw new Error('Neutral fixture denies all authentication'); } } });
    return { scope, implementation, requirement };
  });
  const checkout = async (generation: string, ...alphaSuffix: readonly { readonly tag: string; readonly sql: string }[]) => {
    const workspace = join(root, generation);
    for (const scope of scopes) {
      const migrations = join(workspace, `${scope}-migrations`);
      await mkdir(join(migrations, 'meta'), { recursive: true });
      await writeFile(join(migrations, '0000_records.sql'), `CREATE TABLE ${scope}_records (id text PRIMARY KEY, note text);`);
      const suffix = scope === 'alpha' ? alphaSuffix : [];
      for (const entry of suffix) await writeFile(join(migrations, `${entry.tag}.sql`), entry.sql);
      await journal(migrations, ['0000_records', ...suffix.map(entry => entry.tag)]);
    }
    return workspace;
  };
  const plan = createApplicationAssemblyProfileCatalog('neutral-scoped-replacement').profile('local', profile => {
    for (const { requirement, implementation } of databases) profile.provide(requirement, implementation);
  }).plan();
  const bindings = scopes.map(scope => {
    const implementation = plan.implementations.find(value => {
      const configuration = value.configuration;
      return configuration && typeof configuration === 'object' && !Array.isArray(configuration) && Reflect.get(configuration, 'context') === `${scope}-daemon`;
    });
    if (!implementation) throw new Error('Missing genuine implementation');
    const directory = join(root, `${scope}-private`);
    return { scope, implementation, directory, resource: { implementationId: implementation.id, context: `${scope}-daemon`, image,
      containerName: `neutral-${scope}-db`, volumeName: `neutral-${scope}-data`, port: servers[scope].port,
      credentialFile: join(directory, 'administrator-password'), runtimeBootstrap: {
        credentialFile: join(directory, 'runtime-password'), scriptFile: join(directory, 'runtime-bootstrap.sh') } } };
  });
  const issued = compileApplicationImplementationExecutionRequirements(plan, [applicationLocalPostgresContributor(bindings.map(binding => ({
    implementationId: binding.implementation.id, configurationDigest: binding.implementation.identity.configurationDigest, resources: binding.resource,
    configuration: [], administratorCredential: { source: 'generated' as const }, runtimeCredential: { source: 'generated' as const } })))]);
  const authored = applicationGraphFor(application); if (!authored) throw new Error('Missing genuine authored graph');
  const graph = applicationDeploymentGraphForImplementationPlan(authored, plan);
  const selected = plan.bindings.map(binding => {
    const node = graph.nodes.find(candidate => candidate.kind === 'provider' && candidate.config?.assemblyBinding
      && typeof candidate.config.assemblyBinding === 'object' && Reflect.get(candidate.config.assemblyBinding, 'bindingId') === binding.id);
    const implementation = plan.implementations.find(value => value.id === binding.implementation);
    if (!node || !implementation) throw new Error('Missing genuine graph binding');
    return { graphNodeId: node.id, bindingId: binding.id, implementationId: binding.implementation, configurationDigest: implementation.identity.configurationDigest };
  });
  const selectionAuthority = issueSelectedApplicationImplementationExecution({ graph, profile: plan.profile.id,
    selectedPlan: plan, requirements: issued.artifact, requirementsDigest: issued.digest, selected });
  // One neutral HTTP child per gateway, each a consumer of only its own binding.
  const artifacts: ApplicationRuntimeArtifact[] = [];
  const ports: { artifactId: string; port: number }[] = [];
  for (const scope of scopes) {
    const gateway = graph.nodes.find(node => node.kind === 'gateway' && node.id.includes(`${scope}-records`));
    const query = graph.nodes.find(node => node.kind === 'query' && node.id.includes(`${scope}.read`));
    if (!gateway || !query) throw new Error('Missing genuine gateway or query');
    const source = join(root, `${scope}-consumer.mjs`), port = await freePort();
    // A generated gateway's readiness answers the listener's private check.
    const bytes = `import http from 'node:http'; const check = process.env.ARCHIMANCY_LOCAL_LISTENER_CHECK;
const server = http.createServer((req,res)=>{ if (check && req.headers['x-archimancy-local-listener-check'] === check) res.setHeader('x-archimancy-local-listener-check', check); res.writeHead(200); res.end(${JSON.stringify(scope)}); });
server.listen(Number(process.env.PORT),'127.0.0.1'); process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`;
    await writeFile(source, bytes);
    const artifact: ApplicationRuntimeArtifact = { nodeId: gateway.id, name: `${scope}-records`, role: 'reactive', source,
      digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, executionNodeIds: [gateway.id], databaseConsumerNodeIds: [query.id],
      readiness: { path: '/ready', port }, frameworkCredentials: [{ kind: 'cursor', environmentName: 'ARCHIMANCY_CURSOR_SECRET' }] };
    artifacts.push(artifact); ports.push({ artifactId: applicationRuntimeArtifactId(artifact), port });
  }
  const compile = async (generation: string, ...alphaSuffix: readonly { readonly tag: string; readonly sql: string }[]) => {
    const workspace = await checkout(generation, ...alphaSuffix);
    const generated = await emitGeneratedApplicationMigrations({ graph, implementationPlan: plan,
      entrypoint: join(workspace, 'application.ts'), outDir: join(workspace, 'emitted') });
    const migrations = generated.map(value => {
      if (!value.postgresMigration || !value.postgresMigrationDigest || !value.drizzleMigrationsPath
        || !value.retainedAdoptionPath || !value.retainedAdoptionSqlDigest) throw new Error('Missing genuine retained emission');
      const scope = bindings.find(binding => binding.implementation.id === value.postgresMigration?.databaseAuthority.implementationId)?.scope;
      if (!scope) throw new Error('Missing genuine migration binding');
      // The compiler keeps one stable migration identity per binding across generations.
      return applicationPostgresMigrationArtifactRequirement({ id: `neutral-migration.${scope}`, name: value.name, graph, plan,
        entry: { source: value.sourcePath, sqlDigest: value.sqlDigest, digest: value.digest,
          databaseProviderId: value.databaseProviderId, postgresMigration: value.postgresMigration,
          postgresMigrationDigest: value.postgresMigrationDigest, drizzleMigrationsPath: value.drizzleMigrationsPath,
          retainedAdoption: { source: value.retainedAdoptionPath, sqlDigest: value.retainedAdoptionSqlDigest },
          ...(value.retainedSupplemental ? { retainedSupplemental: value.retainedSupplemental.map(entry => ({ key: entry.key, source: entry.sourcePath, sqlDigest: entry.sqlDigest })) } : {}) } });
    });
    return compileLocalRuntimeWorkloadContributions({ graph, plan, requirements: issued.artifact, requirementsDigest: issued.digest,
      artifacts, executable: process.execPath, cwd: root, ports, migrations });
  };
  const containers = new Map<string, Inspect>(), volumes = new Map<string, Docker.Volume>();
  const resourceFor = (name: string) => bindings.find(binding => binding.resource.containerName === name)?.resource;
  const live = (id: string) => [...containers.values()].find(value => value.Id === id || value.Name === `/${id}`);
  const inspect = (id: string) => { const value = live(id); if (!value) throw missing(); return structuredClone(value); };
  let created = 0;
  seams.service = {
    container: {
      create: (options: Parameters<Docker['Service']['container']['create']>[0]) => Effect.sync(() => {
        const resource = resourceFor(options.name ?? ''); if (!resource) throw new Error('Unexpected inert container');
        const id = createHash('sha256').update(`${options.name}-${++created}`).digest('hex');
        const portBindings = { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(resource.port) }] };
        containers.set(resource.containerName, { Id: id, Name: `/${options.name}`, Created: '2026-10-01T00:00:00Z',
          State: { Status: 'created', Running: false }, Config: { Image: options.image, Cmd: options.command ?? null,
            Env: Object.entries(options.env ?? {}).map(([name, value]) => `${name}=${value}`), Labels: options.label ?? {} },
          HostConfig: { NetworkMode: 'bridge', Binds: options.volume ?? null, RestartPolicy: { Name: options.restart, MaximumRetryCount: 0 },
            AutoRemove: options.rm, PortBindings: portBindings },
          NetworkSettings: { Networks: {}, Ports: portBindings },
          Mounts: (options.volume ?? []).map(binding => {
            const [host, destination, flag] = binding.split(':');
            return host === resource.volumeName ? { Type: 'volume', Name: host, Destination: destination, RW: flag !== 'ro' }
              : { Type: 'bind', Source: host, Destination: destination, RW: flag !== 'ro' };
          }) } as unknown as Inspect);
        return output(id);
      }),
      inspect: (id: string) => Effect.suspend(() => { try { return Effect.succeed(inspect(id)); } catch { return Effect.fail(missing()); } }),
      start: (id: string) => Effect.sync(() => { const value = live(id); if (!value) throw missing(); value.State = { ...value.State, Status: 'running', Running: true }; return output(); }),
      stop: (id: string) => Effect.sync(() => { const value = live(id); if (!value) throw missing(); value.State = { ...value.State, Status: 'exited', Running: false }; return output(); }),
      remove: (id: string) => Effect.sync(() => { const value = live(id); if (value?.Name) containers.delete(value.Name.slice(1)); return output(); }),
    },
    volume: {
      create: (options: Parameters<Docker['Service']['volume']['create']>[0]) => Effect.sync(() => {
        volumes.set(options.name, { Name: options.name, Driver: 'local', Options: {}, Labels: options.label ?? {},
          CreatedAt: '2026-10-01T00:00:00Z', Mountpoint: '/inert/' + options.name, Scope: 'local' }); return output(options.name);
      }),
      inspect: (name: string) => Effect.suspend(() => { const value = volumes.get(name); return value ? Effect.succeed(structuredClone(value)) : Effect.fail(missing()); }),
      remove: () => Effect.sync(() => { throw new Error('Retained data removed'); }),
    },
    network: {
      inspect: (name: string) => Effect.suspend(() => name === 'bridge' ? Effect.succeed({ Name: 'bridge', Id: 'bridge-id', Driver: 'bridge', Scope: 'local',
        Created: '2026-10-01T00:00:00Z', EnableIPv6: false, Options: { 'com.docker.network.bridge.default_bridge': 'true' }, Labels: {} }) : Effect.fail(missing())),
      connect: (options: Parameters<Docker['Service']['network']['connect']>[0]) => Effect.sync(() => {
        const value = live(options.container); if (!value) throw missing();
        if (options.network === 'bridge') value.NetworkSettings.Networks = { bridge: { NetworkID: 'bridge-id', Aliases: null } };
        return output();
      }),
    },
  } as unknown as Docker['Service'];
  seams.command = async (context: string, args: readonly string[]) => {
    const scoped = [...containers.values()].filter(value => resourceFor(value.Name?.slice(1) ?? '')?.context === context);
    if (args[0] === 'info') return `${context}-id`;
    if (args[0] === 'inspect') return args.includes('{{.Id}}') ? inspect(args.at(-1) ?? '').Id : JSON.stringify(inspect(args.at(-1) ?? ''));
    if (args[0] === 'port') { const value = live(args[1] ?? ''); return `127.0.0.1:${resourceFor(value?.Name?.slice(1) ?? '')?.port}`; }
    if (args[0] === 'volume') return args[1] === 'inspect' ? JSON.stringify(volumes.get(args.at(-1) ?? '')) : [...volumes.keys()].join('\n');
    if (args[1] === 'inspect') return JSON.stringify(inspect(args.at(-1) ?? ''));
    if (args.includes('--filter')) {
      const filter = args[args.indexOf('--filter') + 1] ?? '';
      if (filter.startsWith('volume=')) return scoped.filter(value => value.Mounts?.some(mount => mount.Type === 'volume' && mount.Name === filter.slice(7))).map(value => value.Id).join('\n');
      if (filter.startsWith('publish=')) return scoped.filter(value => String(resourceFor(value.Name?.slice(1) ?? '')?.port) === filter.slice(8)).map(value => value.Id).join('\n');
      return scoped.map(value => value.Id).join('\n');
    }
    if (args.includes('{{json .}}')) return scoped.map(value => JSON.stringify({ ID: value.Id, Names: value.Name?.slice(1) })).join('\n');
    return scoped.map(value => value.Name?.slice(1)).join('\n');
  };
  const input = { stateRoot: root, application: plan.application, deploymentName: 'development',
    selectionDigest: digestApplicationDeploymentValue(plan), selectedPlan: plan, selectionAuthority,
    requirements: issued.artifact, requirementsDigest: issued.digest, resources: bindings.map(binding => binding.resource),
    contributions: issued.artifact.contributions.map(entry => ({ implementationId: entry.implementation.id, contribution: entry.contribution })),
    artifactDirectories: bindings.map(binding => ({ implementationId: binding.implementation.id, directory: binding.directory })), dockerCommand: seams.command };
  return { databases, bindings, compile, input };
}

async function journal(migrations: string, tags: readonly string[]) {
  await writeFile(join(migrations, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql',
    entries: tags.map((tag, idx) => ({ idx, version: '7', when: 1700000000000 + idx * 1000, tag, breakpoints: true })) }));
}

/** The completed ledgers of the admitted migration, as its first execution leaves them. */
async function seed(admin: ReturnType<typeof postgres>, migration: ApplicationLocalRuntimeWorkloadContract['migrations'][number], scope: Scope) {
  const prior = migration.artifact.spec.postgresMigration, history = prior?.sourceHistory, first = history?.entries[0];
  if (!prior || !history || !first) throw new Error('Missing genuine baseline');
  const lockScope = prior.history.lockScope;
  await admin.unsafe(`CREATE SCHEMA drizzle;
    CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);
    CREATE TABLE ${scope}_records (id text PRIMARY KEY, note text);
    INSERT INTO ${scope}_records VALUES ('retained', 'kept');
    ${applicationMigrationAdoptionHistorySql()}
    ${applicationMigrationHistorySql()}`);
  await admin`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES (${first.hash}, ${first.createdAt})`;
  await admin`INSERT INTO archimancy_migration_adoptions (lock_scope, descriptor_digest, protocol, owner, journal_digest, source_count, name)
    VALUES (${lockScope}, ${history.descriptorDigest}, ${history.protocol}, ${history.owner}, ${history.journalDigest}, 1, ${prior.history.receiptName})`;
  await admin`INSERT INTO archimancy_migration_adoption_sources (lock_scope, source_index, source_key, source_digest, source_hash, source_created_at)
    VALUES (${lockScope}, 0, ${first.key}, ${first.digest}, ${first.hash}, ${first.createdAt})`;
  for (const entry of prior.sources.filter(source => source.key !== first.key)) {
    await admin`INSERT INTO archimancy_migration_history (name, migration_kind, migration_key, digest) VALUES ('fixture', 'application', ${entry.key}, ${entry.digest})`;
  }
  await admin`INSERT INTO archimancy_migration_history (name, migration_kind, migration_key, digest) VALUES ('fixture', 'framework', ${prior.frameworkDigest}, ${prior.frameworkDigest})`;
}

const ledger = async (admin: ReturnType<typeof postgres>) => ({
  drizzle: (await admin`SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`)[0]?.count,
  adoption: (await admin`SELECT source_count FROM archimancy_migration_adoptions`)[0]?.source_count,
});
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pids = (processes: readonly { readonly nodeId: string; readonly pid: number }[]) => Object.fromEntries(processes.map(value => [value.nodeId, value.pid]));

it.skipIf(!postgresBinaries)('replaces one binding\'s scope in place while the other binding keeps serving, rolls back a failed suffix and survives a stop after the fence', async () => {
  if (!postgresBinaries) throw new Error('ARCHIMANCY_E2E_POSTGRES_BIN is required');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-scoped-replacement-')));
  const started: Awaited<ReturnType<typeof startServer>>[] = [];
  try {
    for (const scope of scopes) { await mkdir(join(root, `${scope}-server`)); started.push(await startServer(join(root, `${scope}-server`), postgresBinaries)); }
    const [alphaServer, betaServer] = started; if (!alphaServer || !betaServer) throw new Error('Missing neutral servers');
    for (const server of started) seams.servers.set(server.port, server);
    const f = await fixture(root, { alpha: alphaServer, beta: betaServer });
    const initial = await f.compile('generation-one');
    const consumer = (workloads: ApplicationLocalRuntimeWorkloadContract, scope: Scope) => {
      const implementationId = f.bindings.find(binding => binding.scope === scope)?.implementation.id;
      const found = workloads.connections.find(connection => connection.implementationId === implementationId)?.workloadIdentity;
      if (!found) throw new Error('Missing genuine consumer');
      return found;
    };
    const alphaConsumer = consumer(initial, 'alpha'), betaConsumer = consumer(initial, 'beta');
    expect(alphaConsumer).not.toBe(betaConsumer);
    // The owner marks the running revision as updating before effects, as the controller does.
    const beginUpdate = async () => {
      const active = seams.active; if (!active) throw new Error('Missing actual claim');
      const key = 'local-native-operation/v1alpha1';
      const identity = applicationAlchemyOperationalIdentity({ application: f.input.application, name: f.input.deploymentName });
      const current = await active.store.readRecord(identity, key);
      await active.store.commitRecord(active.claim, { key, expectedRevision: current?.revision ?? 0,
        value: { applicationExecution: { state: 'updating', epoch: active.claim.epoch } }, now: Date.now() });
    };
    const observations: { fenced: boolean; consumersFenced: boolean; alpha: boolean; beta: boolean }[] = [];
    let running: Record<string, number> = {};
    seams.beforeMigration = (fenced, consumersFenced) => observations.push({ fenced, consumersFenced,
      alpha: running[alphaConsumer] !== undefined && alive(running[alphaConsumer] ?? 0), beta: alive(running[betaConsumer] ?? 0) });
    await withApplicationLocalPostgresAlchemyApplication(f.input, initial, async (runtime: ApplicationLocalAlchemyApplicationRuntime) => {
      running = pids(await runtime.apply(initial));
      seams.inertMigration = false;
      for (const [index, scope] of scopes.entries()) {
        const migration = initial.migrations.find(value => value.implementationId === f.bindings[index]?.implementation.id);
        const server = started[index]; if (!migration || !server) throw new Error('Missing genuine migration');
        await seed(server.admin, migration, scope);
      }
      const original = { ...running };

      // A suffix that fails after its destructive statement rolls back as one
      // transaction, and the fenced consumer relaunches over the prior ledger.
      const failing = await f.compile('generation-failing', { tag: '0001_failing',
        sql: 'ALTER TABLE alpha_records DROP COLUMN note;\n--> statement-breakpoint\nCREATE TABLE alpha_records (id bigint);' });
      const refusal = await runtime.apply(failing, beginUpdate).then(() => undefined, (cause: unknown) => cause);
      expect(refusal).toMatchObject({ message: 'LOCAL_APPLICATION_UPDATE_ROLLED_BACK',
        cause: { message: expect.stringContaining('LOCAL_RUNTIME_MIGRATION_ADDITIVE_APPLY_FAILED') } });
      // The suffix ran with alpha's consumer stopped and beta's serving; the
      // restore then verified the prior ledger before relaunching it.
      expect(observations).toEqual([{ fenced: true, consumersFenced: true, alpha: false, beta: true },
        { fenced: false, consumersFenced: false, alpha: false, beta: true }]);
      const restored = applicationLocalRolledBackProcesses(refusal);
      if (!restored) throw new Error('Missing rollback receipt');
      running = pids(restored);
      expect(running[betaConsumer]).toBe(original[betaConsumer]);
      expect(running[alphaConsumer]).not.toBe(original[alphaConsumer]);
      expect(alive(original[alphaConsumer] ?? 0)).toBe(false);
      expect(await alphaServer.admin`SELECT id, note FROM alpha_records`).toEqual([{ id: 'retained', note: 'kept' }]);
      expect(await ledger(alphaServer.admin)).toEqual({ drizzle: 1, adoption: 1 });
      expect(await (await fetch(new URL('/', restored.find(value => value.nodeId === alphaConsumer)?.healthUrl))).text()).toBe('alpha');

      // The corrected suffix drops the column over the retained rows and the
      // successor launches after it commits. Beta keeps its process throughout.
      const candidate = await f.compile('generation-two', { tag: '0001_drop_note', sql: 'ALTER TABLE alpha_records DROP COLUMN note;' });
      const fencedAt = observations.length;
      const updated = pids(await runtime.apply(candidate, beginUpdate));
      expect(observations.slice(fencedAt)).toEqual([{ fenced: true, consumersFenced: true, alpha: false, beta: true }]);
      expect(updated[betaConsumer]).toBe(original[betaConsumer]);
      expect(updated[alphaConsumer]).not.toBe(running[alphaConsumer]);
      expect(alive(running[alphaConsumer] ?? 0)).toBe(false);
      expect(await alphaServer.admin`SELECT * FROM alpha_records`).toEqual([{ id: 'retained' }]);
      expect(await ledger(alphaServer.admin)).toEqual({ drizzle: 2, adoption: 2 });
      expect(await betaServer.admin`SELECT id, note FROM beta_records`).toEqual([{ id: 'retained', note: 'kept' }]);
      expect(await ledger(betaServer.admin)).toEqual({ drizzle: 1, adoption: 1 });
      running = updated;

      // The controller's stop interrupts the next replacement after the fence,
      // before its suffix runs. The previous revision serves again, and the
      // lifetime then retires with both bindings at their committed ledgers.
      const interrupted = await f.compile('generation-three', { tag: '0001_drop_note', sql: 'ALTER TABLE alpha_records DROP COLUMN note;' },
        { tag: '0002_drop_records', sql: 'DROP TABLE alpha_records;' });
      seams.beforeMigration = (fenced, consumersFenced) => {
        observations.push({ fenced, consumersFenced, alpha: alive(running[alphaConsumer] ?? 0), beta: alive(running[betaConsumer] ?? 0) });
        if (fenced) throw new Error('NEUTRAL_CONTROLLER_STOPPED');
      };
      const stopped = await runtime.apply(interrupted, beginUpdate).then(() => undefined, (cause: unknown) => cause);
      expect(stopped).toMatchObject({ message: 'LOCAL_APPLICATION_UPDATE_ROLLED_BACK', cause: { message: 'NEUTRAL_CONTROLLER_STOPPED' } });
      expect(observations.slice(-2)).toEqual([{ fenced: true, consumersFenced: true, alpha: false, beta: true },
        { fenced: false, consumersFenced: false, alpha: false, beta: true }]);
      const resumed = applicationLocalRolledBackProcesses(stopped);
      if (!resumed) throw new Error('Missing rollback receipt');
      expect(pids(resumed)[betaConsumer]).toBe(original[betaConsumer]);
      running = pids(resumed);
      expect(await alphaServer.admin`SELECT * FROM alpha_records`).toEqual([{ id: 'retained' }]);
    });
    expect(Object.values(running).some(alive)).toBe(false);
    expect(await alphaServer.admin`SELECT * FROM alpha_records`).toEqual([{ id: 'retained' }]);
    expect(await ledger(alphaServer.admin)).toEqual({ drizzle: 2, adoption: 2 });
    expect(await ledger(betaServer.admin)).toEqual({ drizzle: 1, adoption: 1 });
  } finally {
    seams.beforeMigration = undefined; seams.inertMigration = true;
    for (const server of started) { seams.servers.delete(server.port); await server.close().catch(() => {}); }
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);
