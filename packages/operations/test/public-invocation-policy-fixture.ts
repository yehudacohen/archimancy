import type { PublicInvocationPolicyContract } from '../src/public-invocation-policy-contract.js';

/** Neutral DATA, not a selected compiler/profile policy or quota enforcement. */
export function publicPolicyContractFixture(): PublicInvocationPolicyContract {
  return { transport: 'same-origin-browser-json-post', credentialHandling: 'validate-recognized-then-public-purpose',
    budgets: { operation: { maximumRequests: 20, windowMs: 60_000, maximumConcurrent: 2 },
      application: { maximumRequests: 100, windowMs: 60_000, maximumConcurrent: 8 } },
    replay: { maximumOriginals: 100, retentionMs: 120_000, maximumResultBytes: 4_096 },
    resultVisibility: 'public-projection', effects: 'same-authority-transaction' };
}
