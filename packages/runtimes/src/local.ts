import { createHash } from 'node:crypto';
import {
  ActorRuntime,
  type ApplicationAssemblyProfileBuilder,
  ApplicationHost,
  type ApplicationProfileFragment,
  Database,
  EventLog,
  IdentityProvider,
  JobRuntime,
  ObjectStorage,
  profileFragment,
  TransactionalDatabase,
  WorkflowEngine,
  WorkflowGateway,
} from '@archimancy/archimancy';
import {
  localHatchetChartVersion,
  localHatchetLiteImage,
  localHatchetServerVersion,
  localNatsJetStreamImage,
  localRivetEngineImage,
  localSeaweedFsImage,
} from '@archimancy/deployment-contract';
import {
  assertBranchName,
  buildRedactionSqlStatements,
  type DatabaseBranchOptions,
  type DatabaseBranchPlan,
  normalizeSqlIdentifier,
  quoteSqlIdentifier,
  type RuntimeDatabaseBranchingController,
} from './branching.js';
import {
  combineProfileFragments,
  formatRuntimeEnvironmentExplanation,
  type ResolvedRuntimeEnvironmentBinding,
  type RuntimeEnvironmentExplanation,
  type RuntimeEnvironmentRecipe,
  type RuntimeProviderExplanationEntry,
  type RuntimeSharedApplicationContract,
} from './environments.js';
import { assertDnsLabel, assertPinnedVersion, shallowMergeSection } from './overrides.js';

/** Canonical PostgreSQL 17 Alpine digest matching Archimancy's tested infrastructure pin manifest. */
export const LOCAL_POSTGRES_17_IMAGE =
  'docker.io/library/postgres@sha256:526f86d93c6ea08fd3f1fe5605650cacc781b2c6013169a0ad8f42c7d3d84f32';

/** Default server connection ceiling for local PostgreSQL containers (prevents 53300 on multi-endpoint apps). */
export const LOCAL_POSTGRES_DEFAULT_MAX_CONNECTIONS = 500;

export const LOCAL_NATS_JETSTREAM_IMAGE = localNatsJetStreamImage;

/** The SeaweedFS image Local runs for owned object storage; the Local object storage contribution accepts no other. */
export const LOCAL_SEAWEEDFS_IMAGE = localSeaweedFsImage;

export const LOCAL_RUNTIME_RELEASE_TRAIN = 'local-2026.12' as const;

export const LOCAL_RUNTIME_PINS = Object.freeze({
  postgres17: LOCAL_POSTGRES_17_IMAGE,
  rivetEngine: localRivetEngineImage,
  hatchetServer: localHatchetServerVersion,
  hatchetChart: localHatchetChartVersion,
  hatchetLite: localHatchetLiteImage,
  natsJetStream: LOCAL_NATS_JETSTREAM_IMAGE,
  seaweedfs: LOCAL_SEAWEEDFS_IMAGE,
});

export type LocalRuntimeEngine = 'rivet' | 'hatchet-jetstream';

/** The port the application's HTTP host prefers when `ports.app` is not set (Local moves it when it is held). */
export const LOCAL_APPLICATION_DEFAULT_PORT = 3000;

/**
 * Host ports Local applies. Local places every other listener (the engine, object storage, framework gateways)
 * itself, avoiding ports in use and keeping the placement a retained environment recorded.
 */
export interface LocalRuntimePorts {
  /** Host port of the first database; further databases use this port + 100 + their index. */
  readonly postgres: number;
  /** Port the application's HTTP host prefers; when another process holds it, Local places the host elsewhere. */
  readonly app: number;
}

export interface LocalPostgresSectionOptions {
  /**
   * Docker context for every container Local runs. Omitted, Local uses the context an existing environment
   * was created with, else `DOCKER_CONTEXT`, else the Docker CLI's current context.
   */
  readonly context?: string;
  readonly image?: string;
  readonly maxConnections?: number;
  readonly containerName?: string;
  readonly volumeName?: string;
  readonly ownerRole?: string;
}

export interface LocalS3SectionOptions {
  readonly enabled?: boolean;
  readonly bucket?: string;
  readonly region?: string;
  readonly prefix?: string;
  /**
   * Omit for a plain Docker volume. `'1Gi'` caps the store with a fixed-capacity volume, which needs Linux or,
   * on macOS, the `orbstack` Docker context.
   */
  readonly storageSize?: '1Gi';
}

export interface LocalRuntimeVariantOptions {
  readonly engine?: LocalRuntimeEngine;
  readonly postgres?: Partial<LocalPostgresSectionOptions>;
  readonly ports?: Partial<LocalRuntimePorts>;
  readonly s3?: Partial<LocalS3SectionOptions>;
  readonly fragments?: readonly ApplicationProfileFragment[];
  readonly providers?: (profile: ApplicationAssemblyProfileBuilder) => void;
}

export interface DefineLocalRuntimeOptions extends LocalRuntimeVariantOptions {
  /** Optional explicit parity assertion against `defineEnvironments({ databases })`. */
  readonly databases?: readonly string[];
  /** Optional explicit parity assertion against `defineEnvironments({ identity: { schema } })`. */
  readonly identitySchema?: string;
  /** Optional named local profile variants (for example `{ test: { engine: 'hatchet-jetstream' } }`). */
  readonly variants?: Readonly<Record<string, LocalRuntimeVariantOptions>>;
}

/**
 * The default database port for an application and environment/variant name: one of 850 slots, 10 ports
 * apart, so it is stable from run to run and rarely shared between applications. The result is in
 * 21001..29491.
 */
export function deterministicLocalPorts(
  application: string,
  environmentName: string,
): Pick<LocalRuntimePorts, 'postgres'> {
  const digest = createHash('sha256')
    .update(`archimancy.localPorts/v1:${application}:${environmentName}`)
    .digest();
  const slot = digest.readUInt16BE(0) % 850;
  return Object.freeze({ postgres: 21_000 + slot * 10 + 1 });
}

function assertSectionKeys(section: object | undefined, allowed: readonly string[], label: string, reason: string): void {
  for (const key of Object.keys(section ?? {})) {
    if (!allowed.includes(key)) {
      throw new TypeError(`defineLocalRuntime ${label}.${key} is not supported: ${reason}`);
    }
  }
}

function assertValidPort(port: number, label: string): number {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new TypeError(`${label} must be an integer TCP port between 1024 and 65535, got ${String(port)}.`);
  }
  return port;
}

function assertValidMaxConnections(value: number): number {
  if (!Number.isInteger(value) || value < 20 || value > 5000) {
    throw new TypeError(`Local PostgreSQL maxConnections must be an integer between 20 and 5000, got ${String(value)}.`);
  }
  return value;
}

export function createLocalDatabaseBranchingController(options: {
  readonly application: string;
  readonly environment: string;
  readonly databases: readonly string[];
  readonly ownerRole: string;
}): RuntimeDatabaseBranchingController {
  const validDatabases = new Set(options.databases);
  const defaultDatabaseId = options.databases[0];
  if (!defaultDatabaseId) {
    throw new TypeError('Local database branching requires at least one declared database.');
  }
  return Object.freeze({
    backend: 'postgres-template' as const,
    branch(name: string, branchOptions: DatabaseBranchOptions): DatabaseBranchPlan {
      const safeName = assertBranchName(name);
      const databaseId = branchOptions.database ?? defaultDatabaseId;
      if (!validDatabases.has(databaseId)) {
        throw new Error(
          `DATABASE_BRANCH_UNKNOWN_DATABASE: database "${databaseId}" is not declared in [${options.databases.join(', ')}].`,
        );
      }
      const redactPolicy = branchOptions.redactPolicy ?? { mode: 'none' as const };
      const sourceDb = normalizeSqlIdentifier(
        `${options.application}_${databaseId}`,
        'Source database',
      );
      const branchDb = normalizeSqlIdentifier(
        `${sourceDb}__branch_${safeName}`,
        'Branch database',
      );
      const ownerRole = normalizeSqlIdentifier(options.ownerRole, 'Database owner role');
      const quotedSource = quoteSqlIdentifier(sourceDb);
      const quotedBranch = quoteSqlIdentifier(branchDb);
      const quotedOwner = quoteSqlIdentifier(ownerRole);

      const sqlStatements: string[] = [
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${sourceDb}' AND pid <> pg_backend_pid();`,
        `DROP DATABASE IF EXISTS ${quotedBranch};`,
        `CREATE DATABASE ${quotedBranch} WITH TEMPLATE ${quotedSource} OWNER ${quotedOwner};`,
        ...buildRedactionSqlStatements(redactPolicy),
      ];

      return Object.freeze({
        apiVersion: 'archimancy.databaseBranch/v1alpha1' as const,
        name: safeName,
        sourceEnvironment: branchOptions.from,
        databaseId,
        backend: 'postgres-template' as const,
        strategy: 'postgres-create-database-template' as const,
        createdBranchDatabaseName: branchDb,
        redactPolicy: Object.freeze({
          mode: redactPolicy.mode,
          ...(redactPolicy.tables ? { tables: Object.freeze({ ...redactPolicy.tables }) } : {}),
        }),
        ...(branchOptions.ttl !== undefined ? { ttl: branchOptions.ttl } : {}),
        localTemplate: Object.freeze({
          sourceDatabase: sourceDb,
          targetDatabase: branchDb,
          ownerRole,
          sqlStatements: Object.freeze(sqlStatements),
        }),
      });
    },
  });
}

function bindLocalRuntimeInstance(
  profileName: string,
  shared: RuntimeSharedApplicationContract,
  options: LocalRuntimeVariantOptions,
  registerProfile: (
    name: string,
    fragments: readonly ApplicationProfileFragment[],
  ) => ReturnType<RuntimeEnvironmentRecipe['bind']>['profile'],
): ResolvedRuntimeEnvironmentBinding {
  const engine: LocalRuntimeEngine = options.engine ?? 'rivet';
  assertSectionKeys(options.ports, ['postgres', 'app'], 'ports',
    'Local places the engine, object storage and framework listeners itself, avoiding ports in use.');
  const defaultPorts: LocalRuntimePorts = Object.freeze({
    ...deterministicLocalPorts(shared.application, profileName),
    app: LOCAL_APPLICATION_DEFAULT_PORT,
  });
  const mergedPorts = shallowMergeSection(defaultPorts, options.ports);
  const ports: LocalRuntimePorts = Object.freeze({
    app: assertValidPort(mergedPorts.resolved.app, 'ports.app'),
    postgres: assertValidPort(mergedPorts.resolved.postgres, 'ports.postgres'),
  });
  // An unset app port keeps the host's own default, so its configuration (and a retained environment) is unchanged.
  const appPortSet = mergedPorts.overriddenKeys.includes('app');

  const postgresDefaults: Required<Omit<LocalPostgresSectionOptions, 'context'>> & Pick<LocalPostgresSectionOptions, 'context'> = {
    image: LOCAL_POSTGRES_17_IMAGE,
    maxConnections: LOCAL_POSTGRES_DEFAULT_MAX_CONNECTIONS,
    containerName: `archimancy-${shared.application}-${profileName}-postgres`,
    volumeName: `archimancy-${shared.application}-${profileName}-data`,
    ownerRole: 'archimancy',
  };
  const mergedPostgres = shallowMergeSection(postgresDefaults, options.postgres);
  const pgContext = mergedPostgres.resolved.context;
  const pgImage = assertPinnedVersion(mergedPostgres.resolved.image, 'postgres.image');
  if (!/^\S+@sha256:[a-f0-9]{64}$/u.test(pgImage)) {
    throw new TypeError(`Local PostgreSQL image must include an immutable @sha256 digest, got ${JSON.stringify(pgImage)}.`);
  }
  const pgMaxConnections = assertValidMaxConnections(mergedPostgres.resolved.maxConnections);
  const pgContainerName = mergedPostgres.resolved.containerName;
  const pgVolumeName = mergedPostgres.resolved.volumeName;
  const pgOwnerRole = mergedPostgres.resolved.ownerRole;

  assertSectionKeys(options.s3, ['enabled', 'bucket', 'region', 'prefix', 'storageSize'], 's3',
    'Local runs its pinned SeaweedFS image and connects the application to it.');
  if (options.s3?.storageSize !== undefined && options.s3.storageSize !== '1Gi') {
    throw new TypeError(`defineLocalRuntime s3.storageSize must be '1Gi' or omitted, got ${JSON.stringify(options.s3.storageSize)}.`);
  }
  const s3Defaults = {
    enabled: shared.objects?.enabled === true || Boolean(options.s3?.enabled),
    bucket: shared.objects?.bucket ?? `${shared.application}-${profileName}-objects`,
    region: 'us-east-1',
  };
  const mergedS3 = shallowMergeSection(s3Defaults, {
    ...(options.s3?.enabled !== undefined ? { enabled: options.s3.enabled } : {}),
    ...(options.s3?.bucket !== undefined ? { bucket: options.s3.bucket } : {}),
    ...(options.s3?.region !== undefined ? { region: options.s3.region } : {}),
  });
  const s3Enabled = mergedS3.resolved.enabled;
  const s3Bucket = mergedS3.resolved.bucket;
  const s3Region = mergedS3.resolved.region;
  const s3StorageSize = options.s3?.storageSize;
  const s3Prefix = options.s3?.prefix;
  const s3Overrides = [...mergedS3.overriddenKeys, ...(s3Prefix !== undefined ? ['prefix'] : []),
    ...(s3StorageSize !== undefined ? ['storageSize'] : [])].sort();

  const coreFragmentId = `runtime.local.${shared.application}.${profileName}`;
  const extraFragments = options.fragments ? [...options.fragments] : [];
  // What Local itself selected, by capability as explain() names it; everything else came from the environment.
  const runtimeDetails = new Map<string, { readonly kind: string; readonly detail: string }>();
  const contextDetail = pgContext === undefined ? '' : `, context=${pgContext}`;

  const coreFragment = profileFragment(coreFragmentId, (profile) => {
    // The environment's own selections come first. Local's defaults then fill only the capabilities they left
    // unbound, so an explicit provider replaces the default instead of binding the capability twice.
    for (const fragment of extraFragments) profile.include(fragment);
    options.providers?.(profile);
    const unbound = (token: Parameters<ApplicationAssemblyProfileBuilder['provides']>[0], name: string, kind: string,
      detail: string) => {
      if (profile.provides(token)) return false;
      runtimeDetails.set(name, { kind, detail });
      return true;
    };

    const primaryDb = Database.postgres.local({
      ...(pgContext === undefined ? {} : { context: pgContext }),
      image: pgImage,
      maxConnections: pgMaxConnections,
      physical: {
        port: ports.postgres,
        containerName: pgContainerName,
        volumeName: pgVolumeName,
      },
    });
    if (unbound(TransactionalDatabase, 'TransactionalDatabase', 'Database.postgres.local',
      `port=${ports.postgres}, maxConnections=${pgMaxConnections}${contextDetail}`)) {
      profile.provide(TransactionalDatabase, primaryDb);
    }
    for (const [index, dbId] of shared.databases.entries()) {
      const dbPort = index === 0 ? ports.postgres : assertValidPort(ports.postgres + 100 + index, `database(${dbId}).port`);
      if (!unbound(TransactionalDatabase.named(dbId), `TransactionalDatabase.named('${dbId}')`, 'Database.postgres.local',
        `port=${dbPort}, maxConnections=${pgMaxConnections}${contextDetail}`)) continue;
      const namedDb = index === 0
        ? primaryDb
        : Database.postgres.local({
            ...(pgContext === undefined ? {} : { context: pgContext }),
            image: pgImage,
            maxConnections: pgMaxConnections,
            physical: {
              port: dbPort,
              containerName: `archimancy-${shared.application}-${profileName}-${dbId}-postgres`,
              volumeName: `archimancy-${shared.application}-${profileName}-${dbId}-data`,
            },
          });
      profile.provide(TransactionalDatabase.named(dbId), namedDb);
    }

    if (engine === 'rivet') {
      // No endpoint: the Local runtime runs the Rivet engine itself. An endpoint would name an engine someone
      // else runs, which nothing starts during development.
      const rivetActors = ActorRuntime.rivet({
        namespace: `${shared.application}-${profileName}`,
        pool: 'actors',
      });
      if (unbound(ActorRuntime, 'ActorRuntime', 'ActorRuntime.rivet', 'engine run by the Local runtime, pool=actors')) {
        profile.provide(ActorRuntime, rivetActors);
      }
      if (unbound(EventLog, 'EventLog', 'EventLog.rivet', `stream=${shared.application}-${profileName}, pool=events`)) {
        profile.provide(EventLog, EventLog.rivet({
          stream: `${shared.application}-${profileName}`,
          pool: 'events',
          actorRuntime: rivetActors,
        }));
      }
      if (unbound(WorkflowEngine, 'WorkflowEngine', 'WorkflowEngine.rivet', `namespace=${shared.application}-${profileName}, pool=workflows`)) {
        profile.provide(WorkflowEngine, WorkflowEngine.rivet({
          namespace: `${shared.application}-${profileName}`,
          pool: 'workflows',
          actorRuntime: rivetActors,
        }));
      }
    } else {
      if (unbound(ActorRuntime, 'ActorRuntime', 'ActorRuntime.local', 'in-process local actor runtime')) {
        profile.provide(ActorRuntime, ActorRuntime.local());
      }
      if (unbound(EventLog, 'EventLog', 'EventLog.jetStream', `name=${shared.application}-${profileName}-events`)) {
        // No storageSize: a declared size is honoured only by a fixed-capacity volume, which macOS hosts have
        // only through the orbstack context. Local needs no cap, so a new event log gets a plain Docker volume; an
        // environment created with the fixed-capacity volume keeps it.
        profile.provide(EventLog, EventLog.jetStream({
          name: `${shared.application}-${profileName}-events`,
          namespace: shared.namespace,
        }));
      }
      if (unbound(WorkflowEngine, 'WorkflowEngine', 'WorkflowEngine.hatchet', `name=${shared.application}-${profileName}-workflows`)) {
        profile.provide(WorkflowEngine, WorkflowEngine.hatchet({
          name: `${shared.application}-${profileName}-workflows`,
          namespace: shared.namespace,
        }));
      }
    }

    // Job runs live in the application database Local already runs, so the default costs no extra process.
    if (unbound(JobRuntime, 'JobRuntime', 'JobRuntime.local', 'job runs kept in the application database')) {
      profile.provide(JobRuntime, JobRuntime.local({ persistence: 'application-database' }));
    }

    if (s3Enabled && unbound(ObjectStorage, 'ObjectStorage', 'ObjectStorage.s3',
      `bucket=${s3Bucket}, region=${s3Region}${s3StorageSize ? `, storageSize=${s3StorageSize}` : ''}`)) {
      const s3Name = `${shared.application}-${profileName}-s3`;
      // No endpoint: Local runs the store, places its port and connects the application to it.
      profile.provide(ObjectStorage, ObjectStorage.s3({
        name: 'objects',
        bucket: s3Bucket,
        region: s3Region,
        forcePathStyle: true,
        ownership: 'direct-provisioned',
        credentialsSecret: {
          apiVersion: 'v1',
          kind: 'Secret',
          name: `${s3Name}-credentials`,
          namespace: shared.namespace,
        },
        ...(s3Prefix !== undefined ? { prefix: s3Prefix } : {}),
        provisioning: {
          kind: 'local-s3',
          enabled: true,
          name: s3Name,
          ...(s3StorageSize !== undefined ? { storageSize: s3StorageSize } : {}),
        },
      }));
    }

    if (shared.identity && shared.identity.provider !== 'custom'
      && unbound(IdentityProvider, 'IdentityProvider', 'IdentityProvider.deterministic', `every request is ${shared.application}-local-developer`)) {
      const deterministic = IdentityProvider.deterministic({
        mode: 'starter',
        application: shared.application,
        subject: `${shared.application}-local-developer`,
        audience: [shared.application],
        catalogRevision: 'local-dev',
        authorityRevision: 'local-dev',
      });
      // Provided as is: the compiler emits a deterministic identity as its fixed admission. Wrapping its
      // authenticate callback in IdentityProvider.from(...) would leave a closure the emitter cannot capture.
      profile.provide(IdentityProvider, deterministic);
    }

    // Routes, schedules and actors call workflows through a gateway; Local runs it inside the application host.
    if (unbound(WorkflowGateway, 'WorkflowGateway', 'WorkflowGateway.local', 'workflow calls admitted by the application host')) {
      profile.provide(WorkflowGateway, WorkflowGateway.local());
    }

    if (unbound(ApplicationHost, 'ApplicationHost', 'ApplicationHost.managed',
      `name=${shared.application}-${profileName}-host, port=${ports.app}${appPortSet ? '' : ' (default)'}; moves when another process holds it`)) {
      profile.provide(ApplicationHost, ApplicationHost.managed({
        name: `${shared.application}-${profileName}-host`,
        ...(appPortSet ? { port: ports.app } : {}),
      }));
    }
  });

  const allFragments: readonly ApplicationProfileFragment[] = Object.freeze([
    coreFragment,
    ...extraFragments,
  ]);
  const combined = combineProfileFragments(`${coreFragmentId}.bundle`, allFragments);
  const registeredProfile = registerProfile(profileName, allFragments);
  const databaseBranching = createLocalDatabaseBranchingController({
    application: shared.application,
    environment: profileName,
    databases: shared.databases,
    ownerRole: pgOwnerRole,
  });

  const pins: Readonly<Record<string, string>> = Object.freeze({
    postgres17: pgImage,
    ...(engine === 'rivet'
      ? { rivetEngine: LOCAL_RUNTIME_PINS.rivetEngine }
      : {
          hatchetServer: LOCAL_RUNTIME_PINS.hatchetServer,
          hatchetChart: LOCAL_RUNTIME_PINS.hatchetChart,
          hatchetLite: LOCAL_RUNTIME_PINS.hatchetLite,
          natsJetStream: LOCAL_RUNTIME_PINS.natsJetStream,
        }),
    ...(s3Enabled ? { seaweedfs: LOCAL_SEAWEEDFS_IMAGE } : {}),
  });

  const overrides: Readonly<Record<string, readonly string[]>> = Object.freeze({
    ...(options.engine !== undefined && options.engine !== 'rivet' ? { engine: Object.freeze(['engine']) } : {}),
    ...(mergedPostgres.overriddenKeys.length > 0 ? { postgres: mergedPostgres.overriddenKeys } : {}),
    ...(mergedPorts.overriddenKeys.length > 0 ? { ports: mergedPorts.overriddenKeys } : {}),
    ...(s3Overrides.length > 0 ? { s3: Object.freeze(s3Overrides) } : {}),
    ...(extraFragments.length > 0 ? { fragments: Object.freeze(extraFragments.map((fragment) => fragment.id)) } : {}),
  });

  /** Every capability the registered profile binds, with the provider that serves it. */
  const providerExplanations = (): readonly RuntimeProviderExplanationEntry[] => {
    const { bindings, declarations } = registeredProfile.resolutionInput;
    const constructors = new Map(declarations.map(declaration => [declaration.key, declaration.display ?? { constructor: declaration.provider.export }]));
    return Object.freeze(bindings.map(binding => {
      const base = binding.capability.interface.split('@')[0] ?? binding.capability.interface;
      const token = binding.capability.qualifier ? `${base}.named('${binding.capability.qualifier}')` : base;
      const runtime = runtimeDetails.get(token);
      return Object.freeze(runtime ? { token, ...runtime } : {
        token,
        kind: constructors.get(binding.implementation)?.constructor ?? binding.implementation,
        detail: constructors.get(binding.implementation)?.detail ?? "selected by this environment's providers or fragments",
      });
    }));
  };

  const explain = (): RuntimeEnvironmentExplanation => {
    const base: Omit<RuntimeEnvironmentExplanation, 'formatText'> = {
      apiVersion: 'archimancy.runtimeExplain/v1alpha1',
      application: shared.application,
      environment: profileName,
      target: 'local',
      releaseTrain: LOCAL_RUNTIME_RELEASE_TRAIN,
      pins,
      databases: shared.databases,
      secrets: shared.secrets.map(({ id, keys, kind }) => ({ id, keys, kind })),
      // Local signs every request in as a fixed developer, whatever identity other environments use.
      ...(shared.identity
        ? {
            identity: {
              provider: runtimeDetails.has('IdentityProvider') ? 'deterministic' : 'custom',
              schemaConfigured: shared.identity.schema.length > 0,
            },
          }
        : {}),
      providers: providerExplanations(),
      defaults: Object.freeze({
        engine: 'rivet',
        postgres: {
          context: 'current Docker context',
          image: LOCAL_POSTGRES_17_IMAGE,
          maxConnections: LOCAL_POSTGRES_DEFAULT_MAX_CONNECTIONS,
        },
        ports: defaultPorts,
      }),
      overrides,
      fragments: Object.freeze(allFragments.map((fragment) => fragment.id)),
      branching: Object.freeze({ backend: 'postgres-template' as const }),
    };
    return Object.freeze({
      ...base,
      formatText: () => formatRuntimeEnvironmentExplanation(base),
    });
  };

  return Object.freeze({
    name: profileName,
    target: 'local' as const,
    fragments: allFragments,
    fragment: combined,
    profile: registeredProfile,
    database: databaseBranching,
    explain,
    metadata: Object.freeze({
      engine,
      ports,
      postgres: {
        context: mergedPostgres.resolved.context,
        image: pgImage,
        maxConnections: pgMaxConnections,
        containerName: mergedPostgres.resolved.containerName,
        volumeName: mergedPostgres.resolved.volumeName,
      },
      s3: s3Enabled
        ? {
            bucket: s3Bucket,
            region: s3Region,
            image: LOCAL_SEAWEEDFS_IMAGE,
          }
        : undefined,
    }),
  });
}

/**
 * Defines a configurable Local runtime bundle with canonical PostgreSQL 17 digest,
 * `maxConnections: 500`, single `engine: 'rivet' | 'hatchet-jetstream'` switch,
 * auto-scoped `local-s3`, deterministic ports, named `variants`, and PostgreSQL
 * template copy-on-write database branching.
 */
export function defineLocalRuntime(
  options: DefineLocalRuntimeOptions = {},
): RuntimeEnvironmentRecipe {
  const recipe: RuntimeEnvironmentRecipe = {
    kind: 'local' as const,
    ...(options.databases !== undefined ? { declaredDatabases: Object.freeze([...options.databases]) } : {}),
    ...(options.identitySchema !== undefined ? { declaredIdentitySchema: options.identitySchema } : {}),
    bind(environmentName, shared, registerProfile) {
      const baseBinding = bindLocalRuntimeInstance(environmentName, shared, options, registerProfile);
      const variantEntries = Object.entries(options.variants ?? {});
      if (variantEntries.length === 0) return baseBinding;

      const resolvedVariants: Record<string, ResolvedRuntimeEnvironmentBinding> = {};
      for (const [variantName, variantOverrides] of variantEntries) {
        const validVariant = assertDnsLabel(variantName, 'Local runtime variant name');
        const profileName = `${environmentName}-${validVariant}`;
        const resolvedEngine = variantOverrides.engine ?? options.engine;
        const resolvedFragments = variantOverrides.fragments ?? options.fragments;
        const resolvedProviders = variantOverrides.providers ?? options.providers;
        const mergedOptions: LocalRuntimeVariantOptions = {
          ...(resolvedEngine !== undefined ? { engine: resolvedEngine } : {}),
          postgres: { ...options.postgres, ...variantOverrides.postgres },
          ports: { ...options.ports, ...variantOverrides.ports },
          s3: { ...options.s3, ...variantOverrides.s3 },
          // Arrays always replace when provided on the variant; inherit base only when omitted.
          ...(resolvedFragments !== undefined ? { fragments: resolvedFragments } : {}),
          ...(resolvedProviders !== undefined ? { providers: resolvedProviders } : {}),
        };
        resolvedVariants[profileName] = bindLocalRuntimeInstance(
          profileName,
          shared,
          mergedOptions,
          registerProfile,
        );
      }

      return Object.freeze({
        ...baseBinding,
        variants: Object.freeze(resolvedVariants),
      });
    },
  };
  return Object.freeze(recipe);
}
