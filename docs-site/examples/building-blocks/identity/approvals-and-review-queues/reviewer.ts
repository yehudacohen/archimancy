// The reviewer screen's data: load the pending credits, follow new ones live, and decide one.
import type { ApplicationSignal, ApplicationSignalIssuance } from '@archimancy/archimancy';
import { ApproveCredit } from './application.js';

type CreditRequest = ApplicationSignalIssuance<typeof ApproveCredit.signal, ApplicationSignal<typeof ApproveCredit.signal>>;

/** The current queue, then each new request as it is issued, until `signal` aborts. */
export async function followPendingCredits(onRequest: (request: CreditRequest) => void, signal: AbortSignal) {
  const initial = await ApproveCredit.subscribe({ signal }).replay({ limit: 100, signal });
  for (const request of initial.items) onRequest(request);
  for await (const request of ApproveCredit.subscribe({ after: initial.cursor, signal })) onRequest(request);
}

/** Approves a credit. A second click, or another lead deciding first, returns `alreadyResolved`. */
export async function approveCredit(request: CreditRequest, note: string) {
  const result = await request.signal.approve({ note }, { idempotencyKey: `${request.id}:approve` });
  return result.status;
}

export async function rejectCredit(request: CreditRequest, reason: string) {
  const result = await request.signal.reject({ reason }, { idempotencyKey: `${request.id}:reject` });
  return result.status;
}
