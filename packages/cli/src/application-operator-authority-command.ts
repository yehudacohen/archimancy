// typecast-file-boundary: generated graph/catalog artifacts are validated at this administrative boundary before creating canonical authority records.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type {
  ApplicationGraph,
  ApplicationIdentityReference,
  ApplicationOperationCatalog,
  ApplicationStaticAuthorityManifest,
} from '@archimancy/core';
import {
  type ApplicationOperatorAuthorityAdmin,
  type ApplicationDeploymentEvidenceReceipt,
  createApplicationOperationAuthorityRuntime,
  createApplicationOperatorAuthorityAdmin,
  listAuthorityApplications,
} from '@archimancy/operations';
import postgres from 'postgres';
import {
  type ApplicationAuthorityDatabaseConnection,
  discoverCnpgDatabaseConnection,
  openApplicationDatabaseTunnel,
} from './application-database-tunnel.js';
import { resolveApplicationInstallationValues } from './application-installation-values.js';

export interface ApplicationOperatorAuthorityIo {
  readonly cwd: string;
  stdout(message: string): void;
}

export interface ApplicationOperatorIdentityOptions {
  readonly issuer: string;
  readonly subject: string;
  readonly identityId?: string;
  readonly kind?: ApplicationIdentityReference['kind'];
  readonly reason: string;
  readonly outDir?: string;
  readonly json?: boolean;
  readonly context?: string;
  readonly namespace?: string;
  readonly clusterNamespace?: string;
  readonly databaseSecret?: string;
  readonly secretKey?: string;
  readonly application?: string;
}

export interface ApplicationOperatorBreakGlassOptions
  extends ApplicationOperatorIdentityOptions {
  readonly incident: string;
  readonly expiresIn: string;
  readonly acknowledge: string;
}

export async function bootstrapApplicationOperator(
  options: ApplicationOperatorIdentityOptions,
  io: ApplicationOperatorAuthorityIo,
): Promise<void> {
  await withAuthority(options, io, async ({ runtime, roleId, identity, issuer }) => {
    const request = {
      id: `operator-bootstrap:${identity.issuer}:${identity.subject}`,
      roleId,
      identity,
      issuedBy: issuer,
      reason: required(options.reason, '--reason'),
    };
    if (typeof runtime.bootstrapRoleAssignment === 'function') {
      const assignment = await runtime.bootstrapRoleAssignment(request);
      return {
        action: 'bootstrap',
        status: assignment ? 'granted' : 'inert',
        identity,
        roleId,
        roleAssignmentIds: assignment ? [assignment.id] : [],
        grantIds: [],
      };
    }
    const grants = await runtime.bootstrapRole(request);
    return {
      action: 'bootstrap',
      status: grants.length > 0 ? 'granted' : 'inert',
      identity,
      roleId,
      grantIds: grants.map((grant) => grant.id),
    };
  });
}

export async function revokeApplicationOperator(
  options: ApplicationOperatorIdentityOptions,
  io: ApplicationOperatorAuthorityIo,
): Promise<void> {
  await withAuthority(options, io, async ({ runtime, roleId, identity }) => {
    const reason = required(options.reason, '--reason');
    if (typeof runtime.revokeRoleAssignmentForIdentity === 'function') {
      const revoked = await runtime.revokeRoleAssignmentForIdentity(roleId, identity, reason);
      const count = revoked.roleAssignments.length + revoked.grants.length;
      return {
        action: 'revoke',
        status: count > 0 ? 'revoked' : 'already-absent',
        identity,
        roleId,
        roleAssignmentIds: revoked.roleAssignments.map((assignment) => assignment.id),
        grantIds: revoked.grants.map((grant) => grant.id),
      };
    }
    const grants = await runtime.revokeRoleForIdentity(roleId, identity, reason);
    return {
      action: 'revoke',
      status: grants.length > 0 ? 'revoked' : 'already-absent',
      identity,
      roleId,
      grantIds: grants.map((grant) => grant.id),
    };
  });
}

export async function breakGlassApplicationOperator(
  options: ApplicationOperatorBreakGlassOptions,
  io: ApplicationOperatorAuthorityIo,
): Promise<void> {
  await withAuthority(options, io, async ({ runtime, roleId, identity, issuer }) => {
    const expiresAt = new Date(Date.now() + durationMilliseconds(options.expiresIn));
    const grants = await runtime.assignBreakGlassRole({
      id: required(options.incident, '--incident'),
      roleId,
      identity,
      issuedBy: issuer,
      reason: required(options.reason, '--reason'),
      acknowledgement: required(options.acknowledge, '--acknowledge'),
      expiresAt: expiresAt.toISOString(),
    });
    return {
      action: 'break-glass',
      status: 'granted',
      identity,
      roleId,
      expiresAt: expiresAt.toISOString(),
      grantIds: grants.map((grant) => grant.id),
    };
  });
}

export async function publishApplicationDeploymentReceipt(
  receipt: ApplicationDeploymentEvidenceReceipt,
  outDir: string,
  io: ApplicationOperatorAuthorityIo,
  deployment?: {
    readonly context: string;
    readonly installationSpec: Readonly<Record<string, unknown>>;
  },
): Promise<boolean> {
  let context: Awaited<ReturnType<typeof loadAuthorityContext>>;
  try {
    context = await loadAuthorityContext(outDir, io, false, deployment);
    if (!context) return false;
    await context.runtime.observeDeploymentReceipt(receipt);
    return true;
  } catch {
    // Deployment evidence is deliberately non-authoritative. During a first
    // apply, the generated database Secret (or the database itself) may not
    // exist yet. Failing to publish this derived receipt must never turn a
    // valid deployment plan into a failed deployment or fabricate authority.
    return false;
  } finally {
    await context?.close().catch(() => undefined);
  }
}

async function withAuthority(
  options: ApplicationOperatorIdentityOptions,
  io: ApplicationOperatorAuthorityIo,
  work: (context: {
    readonly runtime: ApplicationOperatorAuthorityAdmin;
    readonly roleId: string;
    readonly identity: ApplicationIdentityReference;
    readonly issuer: ApplicationIdentityReference;
  }) => Promise<Readonly<Record<string, unknown>>>,
): Promise<void> {
  const context = await loadOperatorAuthorityContext(options, io);
  const identity = applicationOperatorIdentity(options);
  try {
    const result = await work({
      runtime: context.runtime,
      roleId: context.roleId,
      identity,
      issuer: context.issuer,
    });
    io.stdout(options.json ? JSON.stringify(result, null, 2) : summarize(result));
  } finally {
    await context.close();
  }
}

async function loadOperatorAuthorityContext(
  options: ApplicationOperatorIdentityOptions,
  io: ApplicationOperatorAuthorityIo,
): Promise<{
  readonly runtime: ApplicationOperatorAuthorityAdmin;
  readonly roleId: string;
  readonly issuer: ApplicationIdentityReference;
  close(): Promise<void>;
}> {
  const directory = resolve(io.cwd, options.outDir ?? '.archimancy/deploy', 'typekro');
  const graph = await readOptionalJson<ApplicationGraph>(resolve(directory, 'application-graph.json'));
  const connectionEnvironments = graph
    ? new Set(
        graph.nodes.flatMap((node) =>
          node.kind === 'model'
          && 'runtime' in node
          && node.runtime?.authorityName === 'application'
          && node.runtime.connectionEnvName
            ? [node.runtime.connectionEnvName]
            : []),
      )
    : new Set<string>();
  const connectionEnvironment = connectionEnvironments.size === 1 ? [...connectionEnvironments][0] : undefined;
  // @environment runtime DATABASE_URL
  const envDatabaseUrl = (connectionEnvironment ? process.env[connectionEnvironment] : undefined) ?? process.env.DATABASE_URL;
  const kubeContext = options.context?.trim() || undefined;
  const clusterNamespace = options.clusterNamespace?.trim() || undefined;
  const databaseSecret = options.databaseSecret?.trim() || undefined;
  const secretKey = options.secretKey?.trim() || undefined;
  if (!kubeContext && clusterNamespace) {
    throw new Error('--cluster-namespace requires --context <context>.');
  }
  if (!kubeContext && databaseSecret) {
    throw new Error('--database-secret requires --context <context>.');
  }
  if (!kubeContext && secretKey) {
    throw new Error('--secret-key requires --context <context>.');
  }
  if (kubeContext && envDatabaseUrl) {
    throw new Error(
      `Ambiguous database target: --context cannot be combined with ${connectionEnvironment ?? 'DATABASE_URL'} in the environment. Unset the database URL or omit --context.`,
    );
  }
  let databaseUrl = envDatabaseUrl;
  let closeTunnel: (() => Promise<void>) | undefined;
  if (!databaseUrl && kubeContext) {
    const graphConnection = graph ? applicationAuthorityDatabaseConnection(graph) : undefined;
    if (graphConnection) {
      const tunnel = await openApplicationDatabaseTunnel(
        kubeContext,
        {
          ...graphConnection,
          ...(clusterNamespace ? { clusterNamespace } : {}),
          ...(databaseSecret ? { secretName: databaseSecret } : {}),
          ...(secretKey ? { secretKey } : {}),
        },
        { requirePrimary: true },
      );
      databaseUrl = tunnel.url;
      closeTunnel = tunnel.close;
    } else if (options.namespace?.trim()) {
      const discovered = await discoverCnpgDatabaseConnection({
        context: kubeContext,
        namespace: options.namespace.trim(),
        ...(clusterNamespace ? { clusterNamespace } : {}),
        ...(databaseSecret ? { secretName: databaseSecret } : {}),
        ...(secretKey ? { secretKey } : {}),
      });
      const tunnel = await openApplicationDatabaseTunnel(kubeContext, discovered, {
        requirePrimary: true,
      });
      databaseUrl = tunnel.url;
      closeTunnel = tunnel.close;
    } else {
      throw new Error('Missing --namespace <namespace> for automatic database tunneling without resolved local deployment artifacts.');
    }
  }
  if (!databaseUrl) {
    const envHint = connectionEnvironment ? `${connectionEnvironment} or DATABASE_URL` : 'DATABASE_URL';
    throw new Error(`Missing ${envHint}. Export the database URL or pass --context <context> [--namespace <namespace>] before changing operator authority.`);
  }
  let sql: ReturnType<typeof postgres> | undefined;
  try {
    sql = postgres(databaseUrl, {
      max: 1,
      idle_timeout: 2,
      connect_timeout: 10,
      prepare: false,
    });
    let application = options.application?.trim() || graph?.metadata.name;
    if (!application) {
      const applications = await listAuthorityApplications(sql);
      if (applications.length !== 1) {
        throw new Error(
          applications.length === 0
            ? 'No applications found in archimancy_authority_records. Pass --application <name> or deploy the application first.'
            : `Multiple applications found in archimancy_authority_records (${applications.join(', ')}). Pass --application <name>.`,
        );
      }
      const onlyApplication = applications[0];
      if (!onlyApplication) {
        throw new Error('No applications found in archimancy_authority_records. Pass --application <name> or deploy the application first.');
      }
      application = onlyApplication;
    }
    const connectedSql = sql;
    const runtime = createApplicationOperatorAuthorityAdmin({
      sql: connectedSql,
      application,
      schemaMode: 'verify',
    });
    const { roleId, issuer } = await runtime.loadOperatorContext();
    return {
      runtime,
      roleId,
      issuer,
      close: async () => {
        try {
          await connectedSql.end({ timeout: 2 });
        } finally {
          await closeTunnel?.();
        }
      },
    };
  } catch (error) {
    try {
      await sql?.end({ timeout: 2 }).catch(() => undefined);
    } finally {
      await closeTunnel?.().catch(() => undefined);
    }
    throw error;
  }
}

async function loadAuthorityContext(
  outDir: string,
  io: ApplicationOperatorAuthorityIo,
  requireDatabase: boolean,
  deployment?: {
    readonly context: string;
    readonly installationSpec: Readonly<Record<string, unknown>>;
  },
): Promise<{
  readonly runtime: ReturnType<typeof createApplicationOperationAuthorityRuntime>;
  readonly roleId: string;
  readonly issuer: ApplicationIdentityReference;
  close(): Promise<void>;
} | undefined> {
  const directory = resolve(io.cwd, outDir, 'typekro');
  const [graph, catalog] = await Promise.all([
    readJson<ApplicationGraph>(resolve(directory, 'application-graph.json')),
    readJson<ApplicationOperationCatalog>(resolve(directory, 'operation-catalog.json')),
  ]);
  const authorityNodes = graph.nodes.filter((node) => node.kind === 'authorityManifest');
  if (authorityNodes.length !== 1) {
    if (!requireDatabase) return undefined;
    throw new Error(`Expected one authority manifest in ${directory}, found ${authorityNodes.length}. Build the exact application candidate first.`);
  }
  const manifest = authorityNodes[0]!.manifest as ApplicationStaticAuthorityManifest;
  const role = manifest.roles.find((candidate) => candidate.name === 'application-operator');
  if (!role) {
    if (!requireDatabase) return undefined;
    throw new Error('The compiled application does not declare the application-operator role.');
  }
  const connectionEnvironments = new Set(
    graph.nodes
      .flatMap((node) =>
        node.kind === 'model'
        && 'runtime' in node
        && node.runtime?.authorityName === 'application'
        && node.runtime.connectionEnvName
          ? [node.runtime.connectionEnvName]
          : []),
  );
  if (connectionEnvironments.size !== 1) {
    if (!requireDatabase) return undefined;
    throw new Error(`Application operator authority requires exactly one canonical transactional database environment; found ${[...connectionEnvironments].join(', ') || 'none'}.`);
  }
  const connectionEnvironment = [...connectionEnvironments][0]!;
  let databaseUrl = process.env[connectionEnvironment];
  let closeTunnel: (() => Promise<void>) | undefined;
  if (!databaseUrl && deployment) {
    const resolvedGraph = resolveApplicationInstallationValues(
      graph,
      deployment.installationSpec,
      { preserveUnknownReferences: true },
    );
    const connection = applicationAuthorityDatabaseConnection(resolvedGraph);
    if (connection) {
      const tunnel = await openApplicationDatabaseTunnel(
        deployment.context,
        connection,
      );
      databaseUrl = tunnel.url;
      closeTunnel = tunnel.close;
    }
  }
  if (!databaseUrl) {
    if (!requireDatabase) return undefined;
    throw new Error(`Missing ${connectionEnvironment}. Load the application's explicit .env or export the canonical database URL before changing operator authority.`);
  }
  const issuer = manifest.identities.find(
    (candidate) => candidate.subject === 'application-authority',
  );
  if (!issuer) {
    if (!requireDatabase) return undefined;
    throw new Error('The compiled authority manifest has no application authority issuer.');
  }
  const sql = postgres(databaseUrl, {
    max: 1,
    idle_timeout: 2,
    connect_timeout: 10,
    prepare: false,
  });
  const runtime = createApplicationOperationAuthorityRuntime({
    sql,
    application: graph.metadata.name,
    catalog,
    authorityManifest: manifest,
    catalogActivation: 'verify',
  });
  return {
    runtime,
    roleId: role.id,
    issuer,
    close: async () => {
      await sql.end({ timeout: 2 });
      await closeTunnel?.();
    },
  };
}

export function applicationAuthorityDatabaseConnection(
  graph: ApplicationGraph,
): ApplicationAuthorityDatabaseConnection | undefined {
  const connections = new Map<string, ApplicationAuthorityDatabaseConnection>();
  for (const node of graph.nodes) {
    if (node.kind !== 'model' || !('runtime' in node)) continue;
    const runtime = node.runtime;
    if (runtime?.authorityName !== 'application') continue;
    const connection = {
      clusterName: requiredRuntimeString(runtime.clusterName),
      database: requiredRuntimeString(runtime.database),
      secretKey: requiredRuntimeString(runtime.secretKey),
      secretName: requiredRuntimeString(runtime.secretName),
      secretNamespace: requiredRuntimeString(runtime.secretNamespace),
    };
    if (Object.values(connection).some((value) => value === undefined)) {
      return undefined;
    }
    const exact = connection as ApplicationAuthorityDatabaseConnection;
    connections.set(JSON.stringify(exact), exact);
  }
  if (connections.size !== 1) return undefined;
  return [...connections.values()][0];
}

function requiredRuntimeString(value: unknown): string | undefined {
  return typeof value === 'string'
    && value.trim().length > 0
    && !value.includes('${')
    ? value
    : undefined;
}

export function applicationOperatorIdentity(options: ApplicationOperatorIdentityOptions): ApplicationIdentityReference {
  const issuer = canonicalOperatorIssuer(required(options.issuer, '--issuer'));
  const subject = required(options.subject, '--subject');
  const kind = options.kind ?? 'human';
  if (kind === 'execution' || kind === 'pre-authentication-flow' || kind === 'oauth-authorization-flow' || kind === 'anonymous') {
    throw new Error(`--kind ${kind} is framework-managed and cannot receive application-operator authority.`);
  }
  return {
    id: options.identityId?.trim() || `identity:${digestIdentity(issuer, subject)}`,
    kind,
    issuer,
    subject,
  };
}

function canonicalOperatorIssuer(value: string): string {
  if (!/^https?:/iu.test(value)) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('--issuer must be a valid HTTP(S) URL or an exact opaque issuer.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('--issuer URL must not contain credentials, query, or fragment.');
  }
  return url.toString().replace(/\/$/u, '');
}

function digestIdentity(issuer: string, subject: string): string {
  return Buffer.from(`${issuer}\0${subject}`).toString('base64url');
}

function durationMilliseconds(value: string): number {
  const match = /^(\d+)(m|h)$/.exec(value.trim());
  if (!match) throw new Error('--expires-in must be a positive bounded duration such as 30m or 4h.');
  const amount = Number(match[1]);
  const milliseconds = amount * (match[2] === 'h' ? 60 * 60_000 : 60_000);
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0 || milliseconds > 24 * 60 * 60_000) {
    throw new Error('--expires-in must be greater than zero and no more than 24h.');
  }
  return milliseconds;
}

function required(value: string, option: string): string {
  if (!value?.trim()) throw new Error(`${option} requires a non-empty value.`);
  return value.trim();
}

function summarize(result: Readonly<Record<string, unknown>>): string {
  const identity = result.identity as ApplicationIdentityReference;
  return `Application operator ${String(result.action)} ${String(result.status)} for ${identity.issuer} subject ${identity.subject}.`;
}

async function readOptionalJson<T>(path: string): Promise<T | undefined> {
  try {
    return await readJson<T>(path);
  } catch (error) {
    if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}
