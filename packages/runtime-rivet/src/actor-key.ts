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
const maxRivetRunIdChars = 64;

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
