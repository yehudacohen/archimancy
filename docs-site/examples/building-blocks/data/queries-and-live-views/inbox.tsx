// A React component that renders the live inbox. useQuery() reads the snapshot, then keeps it current.
import '@archimancy/react';
import { TeamInbox } from './application.js';

export function Inbox({ teamId }: { teamId: string }) {
  const inbox = TeamInbox({ teamId }).useQuery();
  if (inbox.phase === 'loading' || inbox.phase === 'idle') return <p>Loading…</p>;
  if (inbox.error) return <p>Could not load the inbox.</p>;
  return (
    <ul>
      {inbox.data?.map((ticket) => <li key={ticket.id}>{ticket.subject}</li>)}
      {inbox.stale ? <li>Reconnecting…</li> : null}
    </ul>
  );
}
