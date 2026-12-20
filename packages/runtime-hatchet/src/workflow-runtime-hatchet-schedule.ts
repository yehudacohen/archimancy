// typecast-file-boundary: Hatchet schedule responses are shape-checked before provider records are exposed through the portable schedule contract.
import { createHash } from 'node:crypto';
import type {
  ApplicationWorkflowInvocationMetadata,
  ApplicationWorkflowScheduleResult,
  ApplicationWorkflowScheduleSpec,
} from '@archimancy/archimancy/workflow-runtime';
import { type LocalDevHatchetDispatchTrack, withLocalDevHatchetDispatch } from './local-dev-dispatch-barrier.js';
import { Priority } from '@hatchet-dev/typescript-sdk/v1/index.js';
import { applicationMetadata } from './workflow-runtime-hatchet-metadata.js';
import {
  boundedHatchetOperation,
  defaultHatchetOperationTimeoutMs,
} from './workflow-runtime-hatchet-operation.js';
import { encodeHatchetWorkflowTransportInput } from './workflow-runtime-hatchet-transport.js';
import {
  boundedCronExpression,
  boundedJsonObject,
  boundedScheduleString,
  canonicalWorkflowJson,
} from './workflow-runtime-hatchet-values.js';

interface HatchetCronRecord {
  readonly metadata: { readonly id: string };
  readonly name?: string;
  readonly workflowName?: string;
  readonly input?: unknown;
  readonly cron: string;
  readonly enabled: boolean;
  readonly additionalMetadata?: Readonly<Record<string, unknown>>;
}

interface HatchetCronBoundary {
  readonly cron: {
    list(query: {
      readonly workflow?: string;
      readonly cronName?: string;
      readonly limit?: number;
      readonly offset?: number;
    }): Promise<{ readonly rows?: readonly HatchetCronRecord[] }>;
    create(
      workflow: string,
      input: {
        readonly name: string;
        readonly expression: string;
        readonly input: object;
        readonly additionalMetadata?: Readonly<Record<string, string>>;
        readonly priority?: number;
      },
    ): Promise<HatchetCronRecord>;
    delete(cron: string | HatchetCronRecord): Promise<void>;
  };
}

const maximumSchedulesPerIdentity = 16;
const scheduleFingerprintKey = 'archimancy.schedule.fingerprint';
const scheduleRevisionKey = 'archimancy.schedule.revision';
const scheduleFencingRevisionKey = 'archimancy.schedule.fencingRevision';

function optionalWorkflowScheduleFencingRevision(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('archimancy-workflow-schedule-fencing-revision-invalid');
  }
  return value;
}

function parseRowFencingRevision(row: HatchetCronRecord): number | undefined {
  const raw = row.additionalMetadata?.[scheduleFencingRevisionKey];
  if (typeof raw !== 'string' || !/^\d+$/u.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

/** Exported as a provider-contract test seam; applications use the WorkflowEngine abstraction. */
export async function reconcileHatchetWorkflowSchedule<TInput extends object>(
  client: HatchetCronBoundary,
  contract: string,
  schedule: ApplicationWorkflowScheduleSpec<TInput>,
  metadata?: ApplicationWorkflowInvocationMetadata,
): Promise<ApplicationWorkflowScheduleResult> {
  return withLocalDevHatchetDispatch(client, track => reconcileHatchetWorkflowScheduleInAdmittedDispatch(client, contract, schedule, metadata, track));
}

/** @internal Explicit continuation of the same admitted factory/client call.
 * Not exported by the package; public entrypoints always re-check admission. */
export async function reconcileHatchetWorkflowScheduleInAdmittedDispatch<TInput extends object>(
  client: HatchetCronBoundary, contract: string, schedule: ApplicationWorkflowScheduleSpec<TInput>,
  metadata: ApplicationWorkflowInvocationMetadata | undefined, track: LocalDevHatchetDispatchTrack,
): Promise<ApplicationWorkflowScheduleResult> {
  const id = boundedScheduleString(schedule.id, 'id', 200);
  const revision = boundedScheduleString(schedule.revision, 'revision', 500);
  const fencingRevision = optionalWorkflowScheduleFencingRevision(schedule.fencingRevision);
  if (typeof schedule.enabled !== 'boolean') {
    throw new Error('archimancy-workflow-schedule-enabled-invalid');
  }
  const expression = schedule.enabled
    ? boundedCronExpression(schedule.expression)
    : schedule.expression;
  const encodedInput = boundedJsonObject(schedule.input, 'input', 64 * 1_024);
  const appMetadata = applicationMetadata(metadata);
  const authorityFingerprint = {
    ...(appMetadata['archimancy.trusted-context']
      ? { trustedContext: appMetadata['archimancy.trusted-context'] }
      : {}),
    ...(appMetadata['archimancy.causal-principal']
      ? { causalPrincipal: appMetadata['archimancy.causal-principal'] }
      : {}),
    ...(appMetadata['archimancy.delivery-proof']
      ? { authenticated: true }
      : {}),
  };
  const fingerprint = createHash('sha256')
    .update(canonicalWorkflowJson({
      contract,
      expression,
      input: encodedInput,
      revision,
      ...(fencingRevision !== undefined ? { fencingRevision } : {}),
      ...(Object.keys(authorityFingerprint).length > 0 ? { authority: authorityFingerprint } : {}),
    }))
    .digest('hex');
  const listed = await boundedHatchetOperation(
    () =>
      track(() => client.cron.list({
        workflow: contract,
        cronName: id,
        limit: maximumSchedulesPerIdentity + 1,
        offset: 0,
      })),
    id,
    'list recurring schedule',
    { timeoutMs: defaultHatchetOperationTimeoutMs },
  );
  const rows = (listed.rows ?? []).filter((row) => row.name === id);
  if (rows.length > maximumSchedulesPerIdentity) {
    throw new Error(`archimancy-workflow-schedule-duplicates-exceeded: ${id}`);
  }
  if (fencingRevision !== undefined) {
    let newestRow: HatchetCronRecord | undefined;
    let newestFencingRevision: number | undefined;
    for (const row of rows) {
      const rowFencing = parseRowFencingRevision(row);
      if (rowFencing !== undefined && (newestFencingRevision === undefined || rowFencing > newestFencingRevision)) {
        newestFencingRevision = rowFencing;
        newestRow = row;
      }
    }
    if (newestFencingRevision !== undefined && fencingRevision < newestFencingRevision) {
      const currentRevision = typeof newestRow?.additionalMetadata?.[scheduleRevisionKey] === 'string'
        ? newestRow.additionalMetadata[scheduleRevisionKey]
        : revision;
      return {
        id,
        revision: currentRevision,
        fencingRevision: newestFencingRevision,
        state: 'stale',
        ...(newestRow?.metadata.id ? { providerId: newestRow.metadata.id } : {}),
      };
    }
  }
  const matching =
    rows.length === 1
    && rows[0]?.enabled === true
    && rows[0]?.cron === expression
    && rows[0]?.additionalMetadata?.[scheduleFingerprintKey] === fingerprint;
  if (schedule.enabled && matching) {
    const row = rows[0]!;
    return {
      id,
      revision,
      ...(fencingRevision !== undefined ? { fencingRevision } : {}),
      state: 'unchanged',
      providerId: row.metadata.id,
    };
  }
  await Promise.all(
    rows.map((row) =>
      boundedHatchetOperation(
        () => track(async () => {
          try {
            await client.cron.delete(row);
          } catch (error) {
            if (!isHatchetNotFoundError(error)) throw error;
          }
        }),
        id,
        'remove recurring schedule',
        { timeoutMs: defaultHatchetOperationTimeoutMs },
      ),
    ),
  );
  if (!schedule.enabled) {
    return {
      id,
      revision,
      ...(fencingRevision !== undefined ? { fencingRevision } : {}),
      state: rows.length > 0 ? 'removed' : 'unchanged',
    };
  }
  const created = await boundedHatchetOperation(
    () =>
      track(() => client.cron.create(contract, {
        name: id,
        expression,
        input: encodeHatchetWorkflowTransportInput(encodedInput, metadata),
        additionalMetadata: {
          ...appMetadata,
          [scheduleRevisionKey]: revision,
          [scheduleFingerprintKey]: fingerprint,
          ...(fencingRevision !== undefined ? { [scheduleFencingRevisionKey]: String(fencingRevision) } : {}),
        },
        ...(metadata?.priority
          ? {
              priority:
                metadata.priority === 'high'
                  ? Priority.HIGH
                  : metadata.priority === 'low'
                    ? Priority.LOW
                    : Priority.MEDIUM,
            }
          : {}),
      })),
    id,
    'create recurring schedule',
    { timeoutMs: defaultHatchetOperationTimeoutMs },
  );
  return {
    id,
    revision,
    ...(fencingRevision !== undefined ? { fencingRevision } : {}),
    state: 'created',
    providerId: created.metadata.id,
  };
}

/** @internal Returns true when a Hatchet delete response indicates the row is already absent (HTTP 404 / NotFound). */
export function isHatchetNotFoundError(error: unknown): boolean {
  const visited = new Set<unknown>();
  let current: unknown = error;
  while (current !== undefined && current !== null && !visited.has(current)) {
    visited.add(current);
    if (typeof current === 'object') {
      const record = current as Record<string, unknown>;
      const status = record.status ?? record.statusCode;
      if (status === 404 || status === '404') return true;
      const response = record.response;
      if (response && typeof response === 'object') {
        const responseStatus = (response as Record<string, unknown>).status
          ?? (response as Record<string, unknown>).statusCode;
        if (responseStatus === 404 || responseStatus === '404') return true;
      }
      if (record.code === 'NOT_FOUND' || record.code === 5) return true;
      if (typeof record.message === 'string' && /\b404\b|not found/iu.test(record.message)) {
        return true;
      }
      current = record.cause;
      continue;
    }
    break;
  }
  return false;
}
