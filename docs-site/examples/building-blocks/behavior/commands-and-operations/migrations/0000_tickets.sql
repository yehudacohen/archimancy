CREATE TABLE tickets (
  id text PRIMARY KEY,
  subject text NOT NULL,
  body text NOT NULL,
  team text,
  status text NOT NULL DEFAULT 'open'
);

CREATE TABLE ticket_owners (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  generation integer NOT NULL DEFAULT 0
);

CREATE TABLE ticket_claims (
  id uuid PRIMARY KEY,
  request jsonb NOT NULL,
  previous_owner_id text,
  outcome text NOT NULL DEFAULT 'rejected',
  operated_at timestamptz NOT NULL DEFAULT now(),
  rejection_code text NOT NULL DEFAULT '',
  operated_by_principal_id text NOT NULL DEFAULT '',
  request_digest text NOT NULL DEFAULT '',
  generation integer NOT NULL DEFAULT 0
);
