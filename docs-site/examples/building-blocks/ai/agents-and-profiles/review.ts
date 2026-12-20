// The reply-drafting agent writes drafts only. A support lead approves each draft before it is sent.
import { type } from '@archimancy/archimancy/dsl';
import { application, Reply } from './app.js';

const workflow = application.workflow;

// 1. The decision, visible to and decided by support leads only.
export const ApproveReply = workflow.signal('replies.approve.v1', {
  input: type({ replyId: 'string', ticketId: 'string', body: 'string' }),
  actions: { approve: type({}), reject: type({ reason: 'string' }) },
});
application.role('support-lead').can(ApproveReply.read, ApproveReply.approve, ApproveReply.reject);

// 2. The step that sends. It runs as its own identity, never as the agent.
const ReplySender = application.serviceIdentity('reply-sender');
ReplySender.can(Reply.update);
const setReplyStatus = workflow(
  'replies.set-status.v1',
  { input: type({ replyId: 'string', status: "'sent' | 'discarded'", 'decidedBy?': 'string' }), output: type({ ok: 'boolean' }) },
  { identity: ReplySender, authority: [Reply.update.all()], retries: 3, idempotencyKey: input => `${input.replyId}:${input.status}` },
  async ({ replyId, status, decidedBy }) => {
    // Hand the reply to your mail provider here, keyed by replyId so a retry sends it once.
    await Reply.update({ identity: replyId, patch: { status, decidedBy } });
    return { ok: true };
  },
);

// 3. Every new draft waits for a support lead, for up to eight hours, without holding a worker.
export const reviewReply = workflow(
  'replies.review.v1',
  { input: type({ replyId: 'string', ticketId: 'string', body: 'string' }), output: type({ status: "'sent' | 'discarded'" }) },
  async (input) => {
    const review = await workflow.emitSignal(ApproveReply, {
      input,
      target: { replyId: input.replyId },
      expiresIn: '8h',
      authorize: [{ role: 'support-lead' }],
    });
    type Outcome = { status: 'sent' | 'discarded'; decidedBy?: string };
    const outcome = await (await review()).match<Outcome>({
      approve: async ({ actor }) => ({ status: 'sent', decidedBy: actor.id }),
      reject: async ({ actor }) => ({ status: 'discarded', decidedBy: actor.id }),
      expired: async () => ({ status: 'discarded' }),
    });
    await setReplyStatus({ replyId: input.replyId, ...outcome });
    return { status: outcome.status };
  },
);

Reply.on.create(async function reviewNewDraft({ value }) {
  if (value.status !== 'draft') return;
  await reviewReply.start({ replyId: value.id, ticketId: value.ticketId, body: value.body }, { idempotencyKey: value.id });
});
