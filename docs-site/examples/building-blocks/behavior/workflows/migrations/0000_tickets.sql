CREATE TABLE tickets (
  id text PRIMARY KEY,
  subject text NOT NULL,
  body text NOT NULL,
  team text,
  status text NOT NULL DEFAULT 'open'
);
