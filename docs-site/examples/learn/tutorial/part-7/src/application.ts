import { ApplicationRequestError, TransactionalDatabase, type } from '@archimancy/archimancy';
import { application } from './app';
import './cluster';
import { environments } from './environments';
import { credits, messages, teamProposals, tickets } from './schema';

// The program asks for a transactional database named `main`; each environment's profile supplies the real one.
const provider = application.inject(TransactionalDatabase.named('main'));
const database = application.database.bind('main', { provider, schema: { tickets, messages, credits, teamProposals }, migrations: '../drizzle' });
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Message = application.model(messages, { name: 'Message', database });
export const Credit = application.model(credits, { name: 'Credit', database });
export const TeamProposal = application.model(teamProposals, { name: 'TeamProposal', database });

// A live view: every ticket that is not closed, newest first.
export const Inbox = Ticket.view({
  input: type({}),
  output: Ticket.schema.select.array(),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 100 },
}, function inbox(_input, context) {
  return context.select(Ticket)
    .where((ticket) => ticket.status.notEq('closed'))
    .orderBy((ticket) => [ticket.createdAt.desc(), ticket.id.asc()]);
});

// A second live view: one ticket's thread, oldest message first.
export const Thread = Message.view({
  input: type({ ticketId: 'string' }),
  output: Message.schema.select.array(),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 200 },
}, function thread(input, context) {
  return context.select(Message)
    .where((message) => message.ticketId.eq(input.ticketId))
    .orderBy((message) => [message.createdAt.asc(), message.id.asc()]);
});

const http = application.http('api', { namespace: 'my-app-system' });
export const listTickets = http.get('list-tickets', '/tickets', Inbox);
export const readThread = http.get('read-thread', '/thread', Thread);

// A customer opens a ticket with a first message. Ids come from the idempotency key, so a retry writes the same rows.
export const openTicket = http.post('open-ticket', '/tickets', {
  input: type({ customerEmail: 'string.email', subject: 'string > 0', body: 'string > 0' }),
  output: type({ id: 'string' }),
  authorize: (_request, context) => context.principal.id.length > 0,
}, async (request, context) => {
  const ticket = await Ticket.create({
    id: `t-${context.idempotencyKey}`,
    customerEmail: request.input.customerEmail,
    subject: request.input.subject,
  });
  await Message.create({ id: `${ticket.identity}:opened`, ticketId: ticket.identity, author: 'customer', body: request.input.body });
  return { id: ticket.identity };
});

// A command: a support agent replies to a ticket. It writes one Message; the event it commits does the rest.
// It has no authorize rule, so only the roles granted it below may call it.
export const replyToTicket = http.post('reply-to-ticket', '/tickets/:ticketId/replies', {
  input: type({ body: 'string > 0' }),
  output: type({ messageId: 'string' }),
}, async (request, context) => {
  const ticketId = request.params.ticketId ?? '';
  const ticket = await Ticket.get(ticketId);
  if (!ticket) throw new ApplicationRequestError(404, 'ticket_not_found');
  if (ticket.value.status === 'closed') throw new ApplicationRequestError(409, 'ticket_closed');
  const message = await Message.create({
    id: `${ticketId}:${context.idempotencyKey}`,
    ticketId,
    author: context.principal.id,
    body: request.input.body,
  });
  return { messageId: message.identity };
});

// What a ticket's thread means for its status: a reply from support answers it, a customer message reopens it.
// The newest message decides, so handlers that run out of order, or twice, leave the same status.
export async function applyMessage(ticketId: string) {
  return Ticket.edit(ticketId, async (ticket) => {
    if (ticket.status === 'closed') return { status: ticket.status };
    const thread = await Message.find({ where: { ticketId }, limit: 100 });
    const newest = thread.map(({ value }) => value).sort((a, b) =>
      a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt)).at(-1);
    const status = !newest || newest.author === 'customer' ? 'open' : 'answered';
    if (ticket.status !== status) await ticket.update({ status });
    return { status };
  });
}

// An event handler: runs after each Message commits, never for one that rolled back. Handlers for different
// messages may run in any order, which is why applyMessage reads the thread instead of trusting this message.
export const TrackStatus = Message.on.create(async function trackStatus(created) {
  await applyMessage(created.value.ticketId);
});

// Credits: a support agent asks, a support lead approves. The caller always comes from sign-in, never from input.
export const requestCredit = http.post('request-credit', '/tickets/:ticketId/credits', {
  input: type({ amountCents: 'number.integer > 0' }),
  output: type({ creditId: 'string' }),
}, async (request, context) => {
  const ticketId = request.params.ticketId ?? '';
  if (!(await Ticket.get(ticketId))) throw new ApplicationRequestError(404, 'ticket_not_found');
  const credit = await Credit.create({
    id: `c-${context.idempotencyKey}`,
    ticketId,
    amountCents: request.input.amountCents,
    requestedBy: context.principal.id,
  });
  return { creditId: credit.identity };
});

// The approval rule, in one transaction: decide a credit once, and never your own request.
export async function approveCredit(creditId: string, approverId: string) {
  return Credit.edit(creditId, async (credit) => {
    if (credit.status !== 'requested') return { outcome: 'credit_already_decided' as const };
    if (credit.requestedBy === approverId) return { outcome: 'own_credit_request' as const };
    await credit.update({ status: 'approved', decidedBy: approverId });
    return { outcome: 'approved' as const };
  });
}

export const approveCreditRequest = http.post('approve-credit', '/credits/:creditId/approve', {
  input: type({}),
  output: type({ status: "'approved'" }),
}, async (request, context) => {
  const creditId = request.params.creditId ?? '';
  if (!(await Credit.get(creditId))) throw new ApplicationRequestError(404, 'credit_not_found');
  const { outcome } = await approveCredit(creditId, context.principal.id);
  if (outcome !== 'approved') throw new ApplicationRequestError(409, outcome);
  return { status: 'approved' as const };
});

// Leads see the credits waiting for them. A view decides who may read it in its own authorize rule.
export const PendingCredits = Credit.view({
  input: type({}),
  output: Credit.schema.select.array(),
  database,
  authorize: ({ principal }) => principal.roles?.includes('support-lead') === true,
  budgets: { maxRows: 100 },
}, function pendingCredits(_input, context) {
  return context.select(Credit)
    .where((credit) => credit.status.eq('requested'))
    .orderBy((credit) => [credit.createdAt.asc(), credit.id.asc()]);
});
export const listPendingCredits = http.get('pending-credits', '/credits', PendingCredits);

// Team proposals: an agent proposes, a support lead approves. A new proposal always starts as `proposed`,
// stamped with the person the agent acts for.
TeamProposal.create.beforeCommit({ history: true }, async function admitProposal(proposal, input, context) {
  if ('status' in input || 'decidedBy' in input || 'proposedBy' in input) throw new Error('Proposal status is server-owned.');
  if (!['billing', 'technical', 'general'].includes(proposal.value.team)) throw new Error('Propose billing, technical or general.');
  if (!context.principal) throw new Error('A proposal needs a signed-in person.');
  proposal.patch({ spec: { proposedBy: context.principal.id } });
});

// The approval rule, in one transaction: decide a proposal once.
export async function approveProposal(proposalId: string, approverId: string) {
  return TeamProposal.edit(proposalId, async (proposal) => {
    if (proposal.status !== 'proposed') return { outcome: 'proposal_already_decided' as const };
    await proposal.update({ status: 'approved', decidedBy: approverId });
    return { outcome: 'approved' as const };
  });
}

export const approveProposalRequest = http.post('approve-proposal', '/proposals/:proposalId/approve', {
  input: type({}),
  output: type({ status: "'approved'" }),
}, async (request, context) => {
  const proposalId = request.params.proposalId ?? '';
  if (!(await TeamProposal.get(proposalId))) throw new ApplicationRequestError(404, 'proposal_not_found');
  const { outcome } = await approveProposal(proposalId, context.principal.id);
  if (outcome !== 'approved') throw new ApplicationRequestError(409, outcome);
  return { status: 'approved' as const };
});

// Once approved, the ticket moves to the proposed team.
export async function routeTicket(ticketId: string, team: string) {
  return Ticket.edit(ticketId, async (ticket) => {
    if (ticket.team === team) return { routed: false };
    await ticket.update({ team });
    return { routed: true };
  });
}
export const RouteApproved = TeamProposal.on.update(async function routeApproved(changed) {
  if (!changed.changed.includes('status') || changed.current.status !== 'approved') return;
  await routeTicket(changed.current.ticketId, changed.current.team);
});

export const PendingProposals = TeamProposal.view({
  input: type({}),
  output: TeamProposal.schema.select.array(),
  database,
  authorize: ({ principal }) => principal.roles?.includes('support-lead') === true,
  budgets: { maxRows: 100 },
}, function pendingProposals(_input, context) {
  return context.select(TeamProposal)
    .where((proposal) => proposal.status.eq('proposed'))
    .orderBy((proposal) => [proposal.createdAt.asc(), proposal.id.asc()]);
});
export const listPendingProposals = http.get('pending-proposals', '/proposals', PendingProposals);

// Roles: what each kind of person may call. Anything not granted is refused.
export const SupportAgent = application.role('support-agent').can(replyToTicket, requestCredit, TeamProposal.create);
export const SupportLead = application.role('support-lead')
  .can(replyToTicket, requestCredit, approveCreditRequest, TeamProposal.create, approveProposalRequest);

// The MCP server. Its tools are operations you already have; the gateway is where they run.
application.gateway('triage', {
  queries: [Inbox, Thread],
  commands: [TeamProposal.create],
  authorizeCommand: ({ principal }) => principal.id.length > 0,
  // The MCP server routes each tool call to this gateway, so it runs as its own workload.
  deployment: { namespace: 'my-app-system' },
});
export const triageMcp = application.mcp('triage', {
  title: 'Support inbox triage',
  description: 'Read the inbox and propose a team for each ticket.',
  scopes: ['tickets:read'],
  // Only people with these roles may use it. Profiles without an OAuth issuer leave the server out.
  access: { roles: ['support-agent', 'support-lead'], maximumTokenLifetimeSeconds: 3600, withoutOAuth: 'omit' },
  tools: [
    { name: 'inbox', operation: Inbox, title: 'Inbox', description: 'Lists every ticket that is not closed, newest first.' },
    { name: 'thread', operation: Thread, title: 'Thread', description: "Reads one ticket's messages, oldest first." },
    {
      name: 'propose_team',
      operation: TeamProposal.create,
      title: 'Propose a team',
      description: 'Proposes billing, technical or general for one ticket. A support lead approves it.',
      scopes: ['tickets:propose'],
    },
  ],
});

// Escalation: a ticket with no reply from support after a while becomes urgent.
const workflow = application.workflow;

// Steps that change tickets run as this service identity, which may update tickets and nothing else.
const TicketWorker = application.serviceIdentity('ticket-worker');
TicketWorker.can(Ticket.update);

// The decision, in one transaction: only a ticket that is still open and not yet urgent changes.
export async function escalateIfUnanswered(ticketId: string) {
  return Ticket.edit(ticketId, async (ticket) => {
    if (ticket.status !== 'open' || ticket.priority === 'urgent') return { escalated: false };
    await ticket.update({ priority: 'urgent' });
    return { escalated: true };
  });
}

// A step: retried on its own, up to 3 more times, and its result is recorded once it succeeds.
const escalateTicket = workflow(
  'tickets.escalate.v1',
  { input: type({ ticketId: 'string' }), output: type({ escalated: 'boolean' }) },
  { identity: TicketWorker, authority: [Ticket.update.all()], retries: 3, idempotencyKey: (input) => input.ticketId },
  async ({ ticketId }) => escalateIfUnanswered(ticketId),
);

// The durable workflow: wait without holding a worker, then run the step. It survives restarts and redeploys.
const watchTicket = workflow(
  'tickets.watch.v1',
  { input: type({ ticketId: 'string' }), output: type({ escalated: 'boolean' }) },
  async (input, context) => {
    await context.sleep('2m');
    return escalateTicket(input, { idempotencyKey: `${input.ticketId}:escalate` });
  },
);

// One run per ticket. A repeated start with the same key returns the run that already exists.
export async function startWatch(ticketId: string) {
  const run = await watchTicket.start({ ticketId }, { idempotencyKey: ticketId });
  return run.id;
}
Ticket.on.create(async function watchNewTicket(created) {
  await startWatch(created.value.id);
});

export { application, environments };
export const composition = application.composition;
