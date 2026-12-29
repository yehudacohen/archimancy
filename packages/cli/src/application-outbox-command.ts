import {
  DEFAULT_OUTBOX_RETRY_REFUSED_LIMIT,
  MAX_OUTBOX_RETRY_REFUSED_LIMIT,
  type RetryRefusedEventOutboxResult,
  retryRefusedEventOutbox,
} from '@archimancy/archimancy/outbox-refusal';
import postgres from 'postgres';
import {
  discoverCnpgDatabaseConnection,
  openApplicationDatabaseTunnel,
} from './application-database-tunnel.js';

export interface OutboxCommandIo {
  readonly cwd: string;
  stdout(message: string): void;
}

export interface OutboxRetryRefusedOptions {
  readonly databaseUrl?: string;
  readonly context?: string;
  readonly namespace?: string;
  readonly clusterNamespace?: string;
  readonly databaseSecret?: string;
  readonly secretKey?: string;
  readonly dryRun?: boolean;
  readonly apply?: boolean;
  readonly transientOnly?: boolean;
  readonly reasonContains?: string;
  readonly partitionKey?: string;
  readonly limit?: number | string;
  readonly json?: boolean;
}

interface ParsedRetryRefusedOptions {
  readonly apply: boolean;
  readonly transientOnly: boolean;
  readonly reasonContains?: string;
  readonly partitionKey?: string;
  readonly limit: number;
  readonly databaseUrl?: string;
  readonly context?: string;
  readonly namespace?: string;
  readonly clusterNamespace?: string;
  readonly databaseSecret?: string;
  readonly secretKey?: string;
  readonly json: boolean;
}

function parseLimit(raw: number | string | undefined): number {
  if (raw === undefined) return DEFAULT_OUTBOX_RETRY_REFUSED_LIMIT;
  const text = typeof raw === 'number' ? String(raw) : raw.trim();
  if (!/^\d+$/u.test(text)) {
    throw new Error(
      `Invalid --limit ${JSON.stringify(raw)}: expected an integer between 1 and ${MAX_OUTBOX_RETRY_REFUSED_LIMIT}.`,
    );
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_OUTBOX_RETRY_REFUSED_LIMIT) {
    throw new Error(
      `Invalid --limit ${JSON.stringify(raw)}: expected an integer between 1 and ${MAX_OUTBOX_RETRY_REFUSED_LIMIT}.`,
    );
  }
  return value;
}

export function validateOutboxRetryRefusedOptions(
  options: OutboxRetryRefusedOptions,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ParsedRetryRefusedOptions {
  if (options.dryRun && options.apply) {
    throw new Error('Choose at most one of --dry-run or --apply.');
  }
  const transientOnly = options.transientOnly === true;
  if (options.reasonContains !== undefined && options.reasonContains.trim().length === 0) {
    throw new Error('--reason-contains must be a non-empty substring.');
  }
  if (options.partitionKey !== undefined && options.partitionKey.trim().length === 0) {
    throw new Error('--partition-key must be non-empty.');
  }
  if (!transientOnly && options.reasonContains === undefined) {
    throw new Error(
      'Refusing to match all refused outbox rows without a filter. Pass --transient-only, --reason-contains <substring>, or both.',
    );
  }
  const limit = parseLimit(options.limit);

  const explicitDatabaseUrl = options.databaseUrl?.trim() || undefined;
  const envDatabaseUrl = env.DATABASE_URL?.trim() || undefined;
  const context = options.context?.trim() || undefined;
  const namespace = options.namespace?.trim() || undefined;
  const clusterNamespace = options.clusterNamespace?.trim() || undefined;
  const databaseSecret = options.databaseSecret?.trim() || undefined;
  const secretKey = options.secretKey?.trim() || undefined;

  if (context && explicitDatabaseUrl) {
    throw new Error(
      'Ambiguous database target: pass either --database-url or --context/--namespace, not both.',
    );
  }
  if (context && envDatabaseUrl) {
    throw new Error(
      'Ambiguous database target: --context cannot be combined with DATABASE_URL in the environment. Unset DATABASE_URL or omit --context.',
    );
  }
  if (context && !namespace) {
    throw new Error('Missing --namespace <namespace> for --context automatic CNPG database tunneling.');
  }
  if (!context && clusterNamespace) {
    throw new Error('--cluster-namespace requires --context <context> and --namespace <namespace>.');
  }
  if (!context && databaseSecret) {
    throw new Error('--database-secret requires --context <context> and --namespace <namespace>.');
  }
  if (!context && secretKey) {
    throw new Error('--secret-key requires --context <context> and --namespace <namespace>.');
  }
  const databaseUrl = explicitDatabaseUrl ?? envDatabaseUrl;
  if (!databaseUrl && !context) {
    throw new Error(
      'Missing database connection. Pass --database-url <url>, export DATABASE_URL, or pass --context <context> --namespace <namespace>.',
    );
  }

  return {
    apply: options.apply === true,
    transientOnly,
    ...(options.reasonContains !== undefined ? { reasonContains: options.reasonContains } : {}),
    ...(options.partitionKey !== undefined ? { partitionKey: options.partitionKey } : {}),
    limit,
    ...(databaseUrl ? { databaseUrl } : {}),
    ...(context ? { context } : {}),
    ...(namespace ? { namespace } : {}),
    ...(clusterNamespace ? { clusterNamespace } : {}),
    ...(databaseSecret ? { databaseSecret } : {}),
    ...(secretKey ? { secretKey } : {}),
    json: options.json === true,
  };
}

function formatRetrySummary(result: RetryRefusedEventOutboxResult): string {
  const lines = [
    result.mode === 'apply'
      ? `Requeued ${result.requeued} of ${result.matched} matched refused event outbox row(s) (${result.remaining} remaining).`
      : `Dry run: ${result.matched} refused event outbox row(s) matched (0 mutated). Re-run with --apply to requeue.`,
    `Partitions affected: ${result.distinctPartitions}; unblockable downstream unpublished rows: ${result.blockedDownstream}.`,
  ];
  if (result.unrecoverableMissingStreamRow > 0) {
    lines.push(
      `Skipped ${result.unrecoverableMissingStreamRow} unrecoverable missing-stream-row entry(ies) (envelope is NULL and no matching archimancy_public_stream_events row exists).`,
    );
  }
  if (result.oldestCreatedAt && result.newestCreatedAt) {
    lines.push(`Window: ${result.oldestCreatedAt} .. ${result.newestCreatedAt}.`);
  }
  if (result.partitionsWithEarlierUnmatchedRefusal.length > 0) {
    lines.push(
      `Warning: ${result.partitionsWithEarlierUnmatchedRefusal.length} partition(s) have an earlier unmatched refusal and will remain blocked until that earlier refusal is resolved.`,
    );
  }
  for (const sample of result.sampleRefusals) {
    lines.push(`- (${sample.count}x) ${sample.code}: ${sample.message}`);
  }
  return lines.join('\n');
}

export async function runOutboxRetryRefused(
  options: OutboxRetryRefusedOptions,
  io: OutboxCommandIo,
): Promise<RetryRefusedEventOutboxResult> {
  const parsed = validateOutboxRetryRefusedOptions(options);
  let databaseUrl = parsed.databaseUrl;
  let closeTunnel: (() => Promise<void>) | undefined;
  let sql: ReturnType<typeof postgres> | undefined;
  try {
    if (!databaseUrl && parsed.context && parsed.namespace) {
      const connection = await discoverCnpgDatabaseConnection({
        context: parsed.context,
        namespace: parsed.namespace,
        ...(parsed.clusterNamespace ? { clusterNamespace: parsed.clusterNamespace } : {}),
        ...(parsed.databaseSecret ? { secretName: parsed.databaseSecret } : {}),
        ...(parsed.secretKey ? { secretKey: parsed.secretKey } : {}),
      });
      const tunnel = await openApplicationDatabaseTunnel(parsed.context, connection, {
        requirePrimary: true,
      });
      databaseUrl = tunnel.url;
      closeTunnel = tunnel.close;
    }
    if (!databaseUrl) {
      throw new Error('Failed to resolve database connection URL.');
    }
    sql = postgres(databaseUrl, {
      max: 1,
      idle_timeout: 2,
      connect_timeout: 10,
      prepare: false,
    });
    const result = await retryRefusedEventOutbox({
      sql,
      filter: {
        transientOnly: parsed.transientOnly,
        ...(parsed.reasonContains !== undefined ? { reasonContains: parsed.reasonContains } : {}),
        ...(parsed.partitionKey !== undefined ? { partitionKey: parsed.partitionKey } : {}),
      },
      limit: parsed.limit,
      apply: parsed.apply,
    });
    io.stdout(parsed.json ? JSON.stringify(result, null, 2) : formatRetrySummary(result));
    return result;
  } finally {
    try {
      await sql?.end({ timeout: 2 }).catch(() => undefined);
    } finally {
      await closeTunnel?.().catch(() => undefined);
    }
  }
}
