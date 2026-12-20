import { decodeApplicationPublicCommandCarrierDataV2 } from '@archimancy/core/admission';
import type { JsonValue } from '@archimancy/core';

/** Private versioned carrier, never an identity/principal or execution grant. */
const publicCommandContextKeyV2 = 'archimancy.com/public-command-v2';

/** Propagates closed DATA for a future versioned native owner. No existing
 * command execution path accepts it before canonical restore/child admission
 * and same-authority atomic reservation/commit have been implemented. */
export function publicCommandContextValuesV2(encoded: string): Readonly<Record<string, JsonValue>> {
  const data = decodeApplicationPublicCommandCarrierDataV2(encoded);
  return Object.freeze({ [publicCommandContextKeyV2]: JSON.stringify(data) });
}

/** A v2 carrier must never be ignored, stripped or cast into the v1 principal
 * path. In particular, attaching valid JSON cannot grant native execution. */
export function assertNoPublicCommandContextV2(values: Readonly<Record<string, JsonValue>> | undefined): void {
  if (values && publicCommandContextKeyV2 in values) {
    throw new Error('PUBLIC_COMMAND_V2_EXECUTION_UNSUPPORTED');
  }
}
