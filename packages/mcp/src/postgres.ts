import { PostgresApplicationOperationCatalogRepository } from '@archimancy/operations';
import type { ApplicationAuditEvent } from '@archimancy/core';
import type { Sql } from 'postgres';
import type { ApplicationMcpCallAudit, ApplicationMcpCallAuditRecord } from './call-policy.js';
import type { ApplicationMcpCatalogSource } from './contracts.js';
import { createApplicationMcpCatalogSource } from './server.js';

export interface PostgresApplicationMcpCatalogSourceOptions {
  readonly sql: Sql;
  readonly headerCacheTtlMs?: number;
}

export interface PostgresApplicationMcpCatalogSource {
  readonly catalog: ApplicationMcpCatalogSource;
  readonly prepare: () => Promise<void>;
}

/**
 * Reads served operation catalogs from the canonical PostgreSQL catalog
 * repository. MCP keeps no state of its own: both wire eras are stateless.
 * It only verifies the catalog tables; the framework migration creates them.
 */
export function createPostgresApplicationMcpCatalogSource(
  options: PostgresApplicationMcpCatalogSourceOptions,
): PostgresApplicationMcpCatalogSource {
  const repository = new PostgresApplicationOperationCatalogRepository(options.sql, undefined, undefined, {
    ...(options.headerCacheTtlMs !== undefined ? { headerCacheTtlMs: options.headerCacheTtlMs } : {}),
  });
  let prepared: Promise<void> | undefined;
  const prepare = () => {
    prepared ??= repository.prepare('verify').catch((error: unknown) => {
      prepared = undefined;
      throw error;
    });
    return prepared;
  };
  const source = createApplicationMcpCatalogSource(repository);
  return Object.freeze({
    catalog: {
      async served(application: string) {
        await prepare();
        return source.served(application);
      },
    },
    prepare,
  });
}

/**
 * Records MCP tool calls in the application's authority audit
 * (`archimancy_authority_audit`, created by the framework migration) as
 * `mcp.tool-call` events: who the call acted for, the client, the operation
 * and its outcome. Arguments are kept only as a digest.
 */
export function createPostgresApplicationMcpCallAudit(options: {
  readonly sql: Pick<Sql, 'unsafe'>;
  readonly application: string;
}): ApplicationMcpCallAudit & { readonly prepare: () => Promise<void> } {
  return Object.freeze({
    async prepare() {
      await options.sql.unsafe('SELECT application, id, document, occurred_at FROM archimancy_authority_audit LIMIT 0');
    },
    async record(record: ApplicationMcpCallAuditRecord) {
      const { id, occurredAt, onBehalfOf, operation, authorityRevision, correlationId, ...details } = record;
      const event: ApplicationAuditEvent = {
        apiVersion: 'archimancy.audit/v1alpha1',
        id: `mcp-call:${id}`,
        kind: 'mcp.tool-call',
        occurredAt,
        ...(onBehalfOf ? { principal: onBehalfOf } : {}),
        ...(operation ? { operationId: operation.id } : {}),
        authorityRevision: authorityRevision ?? 'anonymous',
        correlationId,
        details: JSON.parse(JSON.stringify({ ...details, ...(operation ? { operationVersion: operation.version } : {}) })),
      };
      await options.sql.unsafe(
        `INSERT INTO archimancy_authority_audit (application, id, document, occurred_at)
         VALUES ($1, $2, $3::text::jsonb, $4::timestamptz)
         ON CONFLICT (application, id) DO NOTHING`,
        [options.application, event.id, JSON.stringify(event), occurredAt],
      );
    },
  });
}
