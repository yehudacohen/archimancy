import { useApplicationIdentitySession } from '@archimancy/react/identity';
import { TeamInbox, Ticket } from './application.js';

// A page of a team's open tickets. The list stays current: a ticket another agent closes disappears.
export function InboxPage({ teamId }: { teamId: string }) {
  const session = useApplicationIdentitySession();
  const inbox = TeamInbox({ teamId }).useQuery();
  const updateTicket = Ticket.update.useMutation();

  if (inbox.phase === 'idle' || inbox.phase === 'loading') return <p>Loading…</p>;
  if (inbox.error) return <p>Could not load the inbox.</p>;
  return (
    <section>
      <h1>{teamId} inbox</h1>
      <p>Signed in: {session.data?.authenticated ? 'yes' : 'no'}</p>
      <ul>
        {inbox.data?.map((ticket) => (
          <li key={ticket.id}>
            {ticket.subject}{' '}
            <button
              type="button"
              disabled={updateTicket.pending}
              onClick={() => updateTicket({ identity: ticket.id, patch: { status: 'closed' } })}
            >
              Close
            </button>
          </li>
        ))}
      </ul>
      {updateTicket.error ? <p>Could not close the ticket.</p> : null}
      {inbox.stale ? <p>Reconnecting…</p> : null}
    </section>
  );
}
