CREATE TABLE neutral_counters (
  id text PRIMARY KEY,
  generation integer NOT NULL DEFAULT 0,
  value integer NOT NULL
);
CREATE TABLE neutral_counter_changes (
  id text PRIMARY KEY,
  request jsonb NOT NULL,
  request_digest text NOT NULL DEFAULT '',
  generation integer NOT NULL DEFAULT 0,
  outcome text NOT NULL DEFAULT 'rejected',
  rejection_code text NOT NULL DEFAULT '',
  operated_by_principal_id text NOT NULL DEFAULT '',
  operated_at timestamptz NOT NULL DEFAULT now(),
  previous_value integer
);
CREATE TABLE neutral_counter_notes (
  id text PRIMARY KEY,
  counter_id text NOT NULL,
  value integer NOT NULL
);
