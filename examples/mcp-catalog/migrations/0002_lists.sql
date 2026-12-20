CREATE TABLE lists (
  id text PRIMARY KEY,
  owner_id text DEFAULT nullif(current_setting('archimancy.principal.id', true), '') NOT NULL,
  title text NOT NULL,
  archived boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX lists_owner ON lists (owner_id);
--> statement-breakpoint
CREATE TYPE archimancy_approval_state AS ENUM ('pending', 'approved', 'denied', 'cancelled', 'expired');
--> statement-breakpoint
CREATE TABLE archimancy_approval_reviews (
  id text PRIMARY KEY,
  grant_request_id text,
  principal_scope text NOT NULL,
  requested_by_identity_id text NOT NULL,
  operation_id text NOT NULL,
  target jsonb NOT NULL,
  requested_scope jsonb NOT NULL,
  evidence jsonb NOT NULL,
  intended_outcome_id text,
  status archimancy_approval_state DEFAULT 'pending' NOT NULL,
  reviewer_identity_id text,
  decision_reason text,
  authority_revision text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  decided_at timestamp with time zone,
  expires_at timestamp with time zone NOT NULL,
  input_digest text,
  consumed_at timestamp with time zone,
  consumed_by_invocation_id text
);
--> statement-breakpoint
CREATE UNIQUE INDEX archimancy_approval_reviews_request_uidx ON archimancy_approval_reviews (grant_request_id);
--> statement-breakpoint
CREATE INDEX archimancy_approval_reviews_queue_idx ON archimancy_approval_reviews (principal_scope, status, created_at);
