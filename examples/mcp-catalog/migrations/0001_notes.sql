CREATE TABLE notes (
  id text PRIMARY KEY,
  owner_id text DEFAULT nullif(current_setting('archimancy.principal.id', true), '') NOT NULL,
  body text NOT NULL
);
--> statement-breakpoint
CREATE INDEX notes_owner ON notes (owner_id);
