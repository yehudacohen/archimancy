import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import { captureUnchangedOwnData } from '../own-data-comparison.js';

interface CapturedValueComparisonRecord {
  readonly digest: string;
  readonly unchanged: () => boolean;
  readonly matches: () => boolean;
}
const capturedValueComparisons = new WeakMap<object, CapturedValueComparisonRecord>();

/** Node-only deployment-value digest. Delegates to the Node-accelerated
 * deployment-contract value digest so deeply-frozen plain subtrees reuse their
 * exact canonical JSON encoding across compiler and server boundaries. */
export function digestLocalRuntimeValue(value: unknown): string {
  return digestApplicationDeploymentValue(value);
}

function captureVerifiedValueComparison(value: unknown): {
  readonly digest: string;
  readonly unchanged: (() => boolean) | undefined;
  readonly matches: () => boolean;
} {
  if (value !== null && typeof value === 'object') {
    const cached = capturedValueComparisons.get(value);
    if (cached?.unchanged()) return cached;
  }
  const unchanged = captureUnchangedOwnData(value);
  const digest = digestLocalRuntimeValue(value);
  const matches = () => unchanged?.() === true || digestLocalRuntimeValue(value) === digest;
  if (unchanged !== undefined && value !== null && typeof value === 'object') {
    capturedValueComparisons.set(value, { digest, unchanged, matches });
  }
  return { digest, unchanged, matches };
}

/** Compute the canonical digest and a matching own-data comparison closure in a
 * single canonicalization pass. When own data later changes or fails fast check,
 * falls back to recomputing `digestLocalRuntimeValue(value) === digest`. */
export function captureLocalRuntimeValueDigestAndComparison(value: unknown): {
  readonly digest: string;
  readonly matches: () => boolean;
} {
  const { digest, matches } = captureVerifiedValueComparison(value);
  return { digest, matches };
}

/** Compare owner-held data at each existing boundary without encoding large
 * unchanged strings again. Mutable own data is freshly checked, including
 * descendants inside frozen containers. When identity or shape differs, the
 * original canonical digest comparison still decides semantic equality.
 * Filesystem and authority checks run independently. */
export function captureLocalRuntimeValueComparison(value: unknown, expectedDigest?: string): () => boolean {
  const captured = captureVerifiedValueComparison(value);
  if (expectedDigest === undefined) return captured.matches;
  // An existing expected digest remains authoritative when the supplied object
  // changed before capture. Never cache that mismatched shape as a match.
  const matched = captured.digest === expectedDigest ? captured.unchanged : undefined;
  return () => matched?.() === true || digestLocalRuntimeValue(value) === expectedDigest;
}
