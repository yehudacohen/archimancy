import { createHash } from 'node:crypto';

/**
 * Rivet Engine enforces a hard 1,024-byte limit on serialized actor keys.
 * Keep normal short keys completely unchanged for backward compatibility, and
 * deterministically digest oversized segments (or oversized multi-segment keys)
 * with SHA-256 so every create/lookup/signal/observe/cancel call maps to the
 * exact same bounded key strictly below 1,024 bytes.
 */
const maxRivetSegmentBytes = 256;
const maxRivetTotalBytes = 512;
const digestPrefixBytes = 48;
const segmentHashDomain = 'archimancy.rivet-actor-key-segment/v1\u0000';
const tupleHashDomain = 'archimancy.rivet-actor-key-tuple/v1\u0000';
const runIdHashDomain = 'archimancy.rivet-run-id/v1\u0000';
const workflowShardHashDomain = 'archimancy.rivet-workflow-shard/v1\u0000';
const maxRivetRunIdChars = 64;
const maxRivetWorkflowShardCount = 100;
const workflowShardRunIdPattern = /^ws(\d{2})_(.+)$/u;

/** Default fixed shard count for sharded Rivet workflow execution actors. */
export const DEFAULT_RIVET_WORKFLOW_SHARD_COUNT = 16;

/**
 * Estimates worst-case UTF-8 byte length after RivetKit key serialization
 * (counting separator/escape characters conservatively as 2 bytes each plus
 * per-segment framing overhead).
 */
function estimatedSerializedSegmentBytes(segment: string): number {
  let bytes = Buffer.byteLength(segment, 'utf8');
  for (let i = 0; i < segment.length; i += 1) {
    const code = segment.charCodeAt(i);
    // RivetKit key serialization escapes ':' and '\' (and may quote/escape ',').
    if (code === 0x3a || code === 0x5c || code === 0x2c) {
      bytes += 1;
    }
  }
  return bytes;
}

function estimatedSerializedKeyBytes(segments: readonly string[]): number {
  let total = 16;
  for (let i = 0; i < segments.length; i += 1) {
    total += estimatedSerializedSegmentBytes(segments[i] ?? '') + 4;
  }
  return total;
}

/** Truncates `value` to at most `maxBytes` UTF-8 bytes without splitting code points. */
function utf8Prefix(value: string, maxBytes: number): string {
  let bytes = 0;
  let result = '';
  for (const ch of value) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (bytes + chBytes > maxBytes) break;
    result += ch;
    bytes += chBytes;
  }
  return result;
}

function sha256Hex(domain: string, value: string): string {
  return createHash('sha256').update(domain).update(value).digest('hex');
}

function digestSegment(segment: string): string {
  // Strip ':' and '\' from the human-readable prefix so Rivet escaping never expands it.
  const cleanPrefix = utf8Prefix(segment.replace(/[:\\,]/gu, '_'), digestPrefixBytes);
  return `${cleanPrefix}~h:${sha256Hex(segmentHashDomain, segment)}`;
}

/**
 * Returns a deterministic Rivet actor key array guaranteed to fit well under
 * Rivet Engine's 1,024-byte actor key limit. Short keys are returned unchanged.
 */
export function boundRivetActorKey(segments: readonly string[]): string[] {
  const withinSegmentLimit = segments.every(
    (segment) => estimatedSerializedSegmentBytes(segment) <= maxRivetSegmentBytes,
  );
  if (withinSegmentLimit && estimatedSerializedKeyBytes(segments) <= maxRivetTotalBytes) {
    return [...segments];
  }

  let bounded = segments.map((segment) =>
    estimatedSerializedSegmentBytes(segment) > maxRivetSegmentBytes
      ? digestSegment(segment)
      : segment,
  );
  if (estimatedSerializedKeyBytes(bounded) <= maxRivetTotalBytes) {
    return bounded;
  }

  bounded = segments.map((segment) =>
    estimatedSerializedSegmentBytes(segment) > digestPrefixBytes
      ? digestSegment(segment)
      : segment,
  );
  if (estimatedSerializedKeyBytes(bounded) <= maxRivetTotalBytes) {
    return bounded;
  }

  return ['~k', sha256Hex(tupleHashDomain, JSON.stringify(segments))];
}

/**
 * Produces a deterministic, fixed-width Rivet workflow `runId` guaranteed to be
 * at most 64 characters (37–39 chars for generated IDs), preventing multi-hop
 * child / `.step` / scheduled / continueAsNew nesting from exceeding downstream
 * idempotency-key length limits (e.g. 256-char Model.edit keys).
 */
export function compactRivetRunId(
  prefix: 'sched' | 'child' | 'detach' | 'cont',
  seed: string,
  preserveShortCallerId = false,
): string {
  if (
    preserveShortCallerId
    && seed.length > 0
    && seed.length <= maxRivetRunIdChars
    && seed === seed.trim()
    && !/[\0\r\n]/u.test(seed)
  ) {
    return seed;
  }
  const digest = sha256Hex(runIdHashDomain, `${prefix}\u0000${seed}`).slice(0, 32);
  return `${prefix}_${digest}`;
}

/**
 * Deterministically maps a routing key to a fixed workflow shard index in
 * `[0, shardCount)`.
 */
export function workflowShardIndexForKey(
  key: string,
  shardCount: number = DEFAULT_RIVET_WORKFLOW_SHARD_COUNT,
): number {
  if (!Number.isSafeInteger(shardCount) || shardCount < 1 || shardCount > maxRivetWorkflowShardCount) {
    throw new Error(
      `Rivet workflow shardCount must be an integer between 1 and ${String(maxRivetWorkflowShardCount)}; got ${String(shardCount)}.`,
    );
  }
  const digest = createHash('sha256').update(workflowShardHashDomain).update(key, 'utf8').digest();
  return digest.readUInt32BE(0) % shardCount;
}

/**
 * Formats a zero-padded shard-prefixed workflow `runId` (`ws<NN>_<suffix>`) so
 * the owning shard is always derivable from the `runId` alone and stays within
 * the 64-character `runId` bound. Two-digit zero padding lets shard counts grow
 * (e.g. `16 → 32 → 64`) without invalidating existing `runId`s.
 */
export function formatWorkflowShardRunId(shardIndex: number, suffix: string): string {
  if (!Number.isSafeInteger(shardIndex) || shardIndex < 0 || shardIndex >= maxRivetWorkflowShardCount) {
    throw new Error(
      `Rivet workflow shardIndex must be an integer between 0 and ${String(maxRivetWorkflowShardCount - 1)}; got ${String(shardIndex)}.`,
    );
  }
  if (suffix.length === 0 || suffix !== suffix.trim() || /[\0\r\n]/u.test(suffix)) {
    throw new Error('Rivet workflow shard runId suffix must be a non-empty trimmed string without control characters.');
  }
  const runId = `ws${String(shardIndex).padStart(2, '0')}_${suffix}`;
  if (runId.length > maxRivetRunIdChars) {
    throw new Error(`Rivet workflow shard runId exceeds ${String(maxRivetRunIdChars)} characters (${String(runId.length)}).`);
  }
  return runId;
}

/**
 * Parses a shard-prefixed workflow `runId` (`ws<NN>_<suffix>`). Returns `null`
 * for legacy non-`ws` `runId`s so callers can route legacy runs cleanly.
 */
export function parseWorkflowShardRunId(
  runId: string,
): { readonly shardIndex: number; readonly suffix: string } | null {
  const match = workflowShardRunIdPattern.exec(runId);
  if (!match) return null;
  const shardText = match[1];
  const suffix = match[2];
  if (!shardText || !suffix) return null;
  return { shardIndex: Number(shardText), suffix };
}

/**
 * Validates a `workflowSharding.shards` count (`1..100`). Two-digit zero
 * padding in `ws00_`..`ws99_` allows expanding shard counts without renaming
 * existing runs.
 */
export function validateRivetWorkflowShardCount(shardCount: number): number {
  if (!Number.isSafeInteger(shardCount) || shardCount < 1 || shardCount > maxRivetWorkflowShardCount) {
    throw new Error(
      `Rivet workflow shardCount must be an integer between 1 and ${String(maxRivetWorkflowShardCount)}; got ${String(shardCount)}.`,
    );
  }
  return shardCount;
}

/**
 * Builds the namespace-unique Rivet actor key for a workflow shard actor.
 * Because Rivet actor keys are namespace-scoped while split workflow worker
 * pools share one namespace, prefixing with the owning pool prevents two
 * pools from colliding on the same shard actor and routing contracts to a
 * runner that does not register them.
 */
export function formatWorkflowShardActorKey(pool: string, shardIndex: number): string[] {
  if (!Number.isSafeInteger(shardIndex) || shardIndex < 0 || shardIndex >= maxRivetWorkflowShardCount) {
    throw new Error(
      `Rivet workflow shardIndex must be an integer between 0 and ${String(maxRivetWorkflowShardCount - 1)}; got ${String(shardIndex)}.`,
    );
  }
  return boundRivetActorKey([pool, `ws${String(shardIndex).padStart(2, '0')}`]);
}

/**
 * Mints a deterministic, shard-prefixed `runId` (`ws<NN>_<kind>_<hash24>`)
 * bounded strictly within 64 characters for child, detached, continuation, or
 * scheduled workflow invocations in sharded mode.
 */
export function deterministicWorkflowShardRunId(
  shardIndex: number,
  kind: 'sched' | 'child' | 'detach' | 'cont',
  seed: string,
): string {
  const digest = sha256Hex(runIdHashDomain, `shard:${kind}\u0000${seed}`).slice(0, 24);
  return formatWorkflowShardRunId(shardIndex, `${kind}_${digest}`);
}
