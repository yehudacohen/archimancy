// typecast-file-boundary: compiler-owned graph and operation-catalog JSON are validated before audit analysis.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  type ApplicationGraph,
  type ApplicationModelNode,
  type ApplicationOperationCatalog,
  type ApplicationQueryNode,
  validateApplicationGraph,
} from '@archimancy/core';
import type { ApplicationDeploymentCommandIo } from './application-deployment-command.js';

export type ApplicationAuditFindingCode =
  | 'AUDIT_UNCLASSIFIED_OPERATION'
  | 'AUDIT_UNGUARDED_PUBLIC_READ'
  | 'AUDIT_MODEL_MISSING_RLS'
  | 'AUDIT_WEBHOOK_UNVALIDATED_PRINCIPAL_SCOPE'
  | 'AUDIT_WORKLOAD_AUTHORITY_INVALID';

export interface ApplicationAuditFinding {
  readonly code: ApplicationAuditFindingCode;
  readonly severity: 'error' | 'warning';
  readonly subject: string;
  readonly summary: string;
  readonly fix: string;
}

export interface ApplicationAuditOptions {
  readonly outDir?: string;
  /** Treat every PostgreSQL model without postgres-rls (unless listed in allowGlobalModels) as an error. */
  readonly requireRls?: boolean;
  /** Models explicitly allowed to remain global (non-RLS). */
  readonly allowGlobalModels?: readonly string[];
  /** Query/route IDs explicitly allowed to serve public/anonymous reads. */
  readonly allowPublicReads?: readonly string[];
  /** Fail on any public/anonymous read that is not listed in allowPublicReads. */
  readonly strictPublicReads?: boolean;
  /** Optional workload-authority verifier (defaults to compiler verification in runApplicationAudit). */
  readonly verifyWorkloadAuthority?: (
    graph: ApplicationGraph,
    catalog: ApplicationOperationCatalog,
  ) => void;
  readonly json?: boolean;
}

export interface ApplicationAuditReport {
  readonly apiVersion: 'archimancy.audit/v1alpha1';
  readonly application: string;
  readonly summary: {
    readonly modelsChecked: number;
    readonly rlsProtectedModels: number;
    readonly queriesChecked: number;
    readonly operationsChecked: number;
    readonly errors: number;
    readonly warnings: number;
  };
  readonly findings: readonly ApplicationAuditFinding[];
}

const trivialAlwaysAllowPattern =
  /^(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>\s*(?:\{\s*return\s+true\s*;?\s*\}|true)$/u;

function isTrivialAlwaysAllowAuthorization(source: string | undefined): boolean {
  if (!source) return false;
  return trivialAlwaysAllowPattern.test(source.trim());
}

function modelDatabaseKey(model: ApplicationModelNode): string {
  return model.database.nodeId;
}

function isTransactionalPostgresModel(model: ApplicationModelNode): boolean {
  return model.database.interface === 'TransactionalDatabase';
}

function hasPostgresRls(model: ApplicationModelNode): boolean {
  const commonAccess = model.common?.access;
  if (
    commonAccess?.enforcement === 'postgres-rls'
    && typeof commonAccess.context === 'string'
    && commonAccess.context.trim().length > 0
    && typeof commonAccess.providerField === 'string'
    && commonAccess.providerField.trim().length > 0
  ) {
    return true;
  }
  const nativeAccess = model.runtime?.nativeRelational?.access;
  return Boolean(
    nativeAccess
    && typeof nativeAccess.context === 'string'
    && nativeAccess.context.trim().length > 0
    && typeof nativeAccess.column === 'string'
    && nativeAccess.column.trim().length > 0
    && typeof nativeAccess.setting === 'string'
    && nativeAccess.setting.trim().length > 0,
  );
}

/**
 * Performs mechanical authority, public-gateway read-access, PostgreSQL RLS
 * (`principalScope`), and workload-authority consistency verification over a
 * compiled ApplicationGraph and ApplicationOperationCatalog.
 */
export function auditApplicationGraph(
  graph: ApplicationGraph,
  catalog: ApplicationOperationCatalog,
  options: Omit<ApplicationAuditOptions, 'outDir' | 'json'> = {},
): ApplicationAuditReport {
  const findings: ApplicationAuditFinding[] = [];
  const allowGlobalModels = new Set(options.allowGlobalModels ?? []);
  const allowPublicReads = new Set(options.allowPublicReads ?? []);

  const models = graph.nodes.filter(
    (node): node is ApplicationModelNode => node.kind === 'model',
  );
  const queries = graph.nodes.filter(
    (node): node is ApplicationQueryNode => node.kind === 'query',
  );
  const modelsById = new Map(models.map((model) => [model.id, model]));
  const operationsByPlacementNodeId = new Map(
    catalog.operations.map((operation) => [operation.placement.nodeId, operation]),
  );

  const rlsModelIds = new Set<string>();
  const databasesWithRls = new Set<string>();
  for (const model of models) {
    if (!isTransactionalPostgresModel(model)) continue;
    if (hasPostgresRls(model)) {
      rlsModelIds.add(model.id);
      databasesWithRls.add(modelDatabaseKey(model));
    }
  }

  // 1. PostgreSQL RLS / principalScope audit on models.
  const postgresModels = models.filter(isTransactionalPostgresModel);
  for (const model of postgresModels) {
    if (rlsModelIds.has(model.id)) continue;
    if (allowGlobalModels.has(model.name) || allowGlobalModels.has(model.id)) continue;
    const mixedRlsDatabase = databasesWithRls.has(modelDatabaseKey(model));
    const severity: 'error' | 'warning' =
      options.requireRls || mixedRlsDatabase ? 'error' : 'warning';
    findings.push({
      code: 'AUDIT_MODEL_MISSING_RLS',
      severity,
      subject: model.id,
      summary: mixedRlsDatabase
        ? `PostgreSQL model "${model.name}" lacks postgres-rls enforcement inside a database where sibling models enforce RLS.`
        : `PostgreSQL model "${model.name}" does not declare postgres-rls principalScope enforcement.`,
      fix: `Attach a \`postgres.rls(...)\` trusted-context policy to model "${model.name}", or pass \`--allow-global-model ${model.name}\` if this table is intentionally global.`,
    });
  }

  // 2. Externally reachable unclassified operations audit.
  for (const operation of catalog.operations) {
    const externallyReachable = operation.transports.some(
      (transport) =>
        transport.transport === 'http'
        || transport.transport === 'mcp'
        || transport.transport === 'event',
    );
    if (externallyReachable && operation.authority.classification === 'unclassified') {
      findings.push({
        code: 'AUDIT_UNCLASSIFIED_OPERATION',
        severity: 'error',
        subject: operation.id,
        summary: `Externally reachable operation "${operation.id}" has unclassified authority.`,
        fix: 'Classify the operation explicitly with `.public()`, `.requirePrincipal(...)`, or a static grant via `ServiceIdentity.can(...)`.',
      });
    }
  }

  // 3. Public / anonymous gateway read-access audit on queries.
  for (const query of queries) {
    const operation = operationsByPlacementNodeId.get(query.id);
    const queryKeys = [query.id, query.name, query.publicId, operation?.id].filter(
      (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0,
    );
    const explicitlyAllowedPublic = queryKeys.some((key) => allowPublicReads.has(key));
    const readRlsModels = query.reads
      .map((read) => modelsById.get(read.model.nodeId))
      .filter((model): model is ApplicationModelNode => model !== undefined && rlsModelIds.has(model.id));

    if (String(query.authorization) === 'undeclared' || !query.authorizationSource.trim()) {
      findings.push({
        code: 'AUDIT_UNGUARDED_PUBLIC_READ',
        severity: 'error',
        subject: query.id,
        summary: `Query "${query.name}" exposes an undeclared authorization policy.`,
        fix: `Declare an explicit \`authorize\` predicate on query "${query.name}" and classify its authority.`,
      });
      continue;
    }

    const isPublicOrAnonymous =
      query.authority?.classification === 'public'
      || query.authority?.anonymousAccess === true
      || operation?.authority.classification === 'public'
      || operation?.authority.anonymousAccess === true;
    const hasTrivialAllow = isTrivialAlwaysAllowAuthorization(query.authorizationSource);

    if (readRlsModels.length > 0 && (isPublicOrAnonymous || hasTrivialAllow) && !explicitlyAllowedPublic) {
      const protectedNames = readRlsModels.map((model) => model.name).sort().join(', ');
      findings.push({
        code: 'AUDIT_UNGUARDED_PUBLIC_READ',
        severity: 'error',
        subject: query.id,
        summary: `Query "${query.name}" reads RLS-protected model(s) (${protectedNames}) with ${isPublicOrAnonymous ? 'public/anonymous access' : 'a trivial always-true authorize callback'}.`,
        fix: `Require an authenticated principal (`.concat(
          `\`authorize: ({ principal }) => Boolean(principal)\` and \`.requirePrincipal(...)\`) for query "${query.name}", or pass \`--allow-public-read ${query.name}\` if intentionally public.`,
        ),
      });
    } else if (options.strictPublicReads && isPublicOrAnonymous && !explicitlyAllowedPublic) {
      findings.push({
        code: 'AUDIT_UNGUARDED_PUBLIC_READ',
        severity: 'error',
        subject: query.id,
        summary: `Query "${query.name}" allows public/anonymous reads and is not in the explicit public-read allowlist.`,
        fix: `Restrict query "${query.name}" to authenticated principals or pass \`--allow-public-read ${query.name}\`.`,
      });
    } else if (
      hasTrivialAllow
      && !isPublicOrAnonymous
      && query.authority?.classification !== 'assigned'
      && !explicitlyAllowedPublic
    ) {
      findings.push({
        code: 'AUDIT_UNGUARDED_PUBLIC_READ',
        severity: 'warning',
        subject: query.id,
        summary: `Query "${query.name}" uses a trivial \`() => true\` authorize callback without explicit \`.public()\` or \`assigned\` classification.`,
        fix: `Either mark query "${query.name}" explicitly \`.public()\` or enforce a principal check inside \`authorize\`.`,
      });
    }
  }

  // 4. Webhook trustPrincipalScope contract check.
  for (const node of graph.nodes) {
    if (node.kind !== 'server') continue;
    for (const route of node.routes) {
      const fnRoute = route.functionNative;
      if (!fnRoute?.trustPrincipalScope) continue;
      const inputSchema = fnRoute.input?.jsonSchema;
      const properties = inputSchema && typeof inputSchema === 'object'
        ? Reflect.get(inputSchema, 'properties')
        : undefined;
      const required = inputSchema && typeof inputSchema === 'object'
        ? Reflect.get(inputSchema, 'required')
        : undefined;
      const hasRequiredPrincipalScope =
        properties !== null
        && typeof properties === 'object'
        && Reflect.get(properties, 'principalScope') !== undefined
        && Array.isArray(required)
        && required.includes('principalScope');
      if (!hasRequiredPrincipalScope) {
        findings.push({
          code: 'AUDIT_WEBHOOK_UNVALIDATED_PRINCIPAL_SCOPE',
          severity: 'error',
          subject: `${node.id}.${route.id}`,
          summary: `Server route "${node.id}.${route.id}" enables trustPrincipalScope without a required principalScope input field.`,
          fix: 'Declare a required string `principalScope` property on the verified webhook payload schema, or disable `trustPrincipalScope`.',
        });
      }
    }
  }

  // 5. Workload authority / execution serviceIdentity consistency check.
  if (options.verifyWorkloadAuthority) {
    try {
      options.verifyWorkloadAuthority(graph, catalog);
    } catch (error) {
      findings.push({
        code: 'AUDIT_WORKLOAD_AUTHORITY_INVALID',
        severity: 'error',
        subject: graph.metadata.name,
        summary: error instanceof Error ? error.message : String(error),
        fix: 'Align workload serviceIdentity grants and authority declarations so all workload authority envelopes compile cleanly.',
      });
    }
  }

  findings.sort(
    (left, right) =>
      (left.severity === right.severity ? 0 : left.severity === 'error' ? -1 : 1)
      || left.code.localeCompare(right.code)
      || left.subject.localeCompare(right.subject),
  );

  const errors = findings.filter((finding) => finding.severity === 'error').length;
  const warnings = findings.filter((finding) => finding.severity === 'warning').length;

  return Object.freeze({
    apiVersion: 'archimancy.audit/v1alpha1' as const,
    application: graph.metadata.name,
    summary: Object.freeze({
      modelsChecked: postgresModels.length,
      rlsProtectedModels: rlsModelIds.size,
      queriesChecked: queries.length,
      operationsChecked: catalog.operations.length,
      errors,
      warnings,
    }),
    findings: Object.freeze(findings),
  });
}

async function readCompiledAuditInputs(outDir: string, cwd: string): Promise<{
  readonly graph: ApplicationGraph;
  readonly catalog: ApplicationOperationCatalog;
}> {
  const directory = resolve(cwd, outDir, 'typekro');
  const rawGraph: unknown = JSON.parse(
    await readFile(resolve(directory, 'application-graph.json'), 'utf8'),
  );
  const graphDiagnostics = validateApplicationGraph(rawGraph as ApplicationGraph);
  if (graphDiagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
    throw new Error(
      `Invalid compiled application graph in ${directory}: ${graphDiagnostics.map((d) => d.message).join('; ')}`,
    );
  }
  const rawCatalog: unknown = JSON.parse(
    await readFile(resolve(directory, 'operation-catalog.json'), 'utf8'),
  );
  if (!rawCatalog || typeof rawCatalog !== 'object' || !Array.isArray(Reflect.get(rawCatalog, 'operations'))) {
    throw new Error(`Invalid compiled operation catalog in ${directory}.`);
  }
  return {
    graph: rawGraph as ApplicationGraph,
    catalog: rawCatalog as ApplicationOperationCatalog,
  };
}

/**
 * Runs the mechanical authority, public-gateway read-access, and PostgreSQL RLS
 * (`principalScope`) audit over compiled Archimancy graph artifacts.
 */
export async function runApplicationAudit(
  options: ApplicationAuditOptions,
  io: ApplicationDeploymentCommandIo,
): Promise<number> {
  const outDir = options.outDir ?? '.archimancy/deploy';
  const { graph, catalog } = await readCompiledAuditInputs(outDir, io.cwd);
  let verifyWorkloadAuthority = options.verifyWorkloadAuthority;
  if (!verifyWorkloadAuthority) {
    try {
      // static-import-exception: keep compiler loading lazy until CLI audit executes.
      const { compileApplicationWorkloadAuthority } = await import('@archimancy/compiler');
      verifyWorkloadAuthority = (candidateGraph, candidateCatalog) => {
        compileApplicationWorkloadAuthority(candidateGraph, candidateCatalog);
      };
    } catch {
      verifyWorkloadAuthority = undefined;
    }
  }
  const report = auditApplicationGraph(graph, catalog, {
    ...options,
    ...(verifyWorkloadAuthority ? { verifyWorkloadAuthority } : {}),
  });

  if (options.json) {
    io.stdout(JSON.stringify(report));
  } else {
    io.stdout(
      `Audit (${report.application}): ${report.summary.modelsChecked} postgres model(s) (${report.summary.rlsProtectedModels} with RLS), ${report.summary.queriesChecked} query(ies), ${report.summary.operationsChecked} operation(s).`,
    );
    for (const finding of report.findings) {
      const prefix = finding.severity === 'error' ? 'FAIL' : 'WARN';
      io.stdout(`${prefix} [${finding.code}] ${finding.subject}: ${finding.summary}`);
      io.stdout(`  fix: ${finding.fix}`);
    }
    io.stdout(
      `Audit summary: ${report.summary.errors} error(s), ${report.summary.warnings} warning(s).`,
    );
  }

  return report.summary.errors === 0 ? 0 : 1;
}
