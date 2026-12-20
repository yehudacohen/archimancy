CREATE TABLE tickets (
  id text PRIMARY KEY,
  subject text NOT NULL,
  team text,
  status text NOT NULL DEFAULT 'open'
);
CREATE TABLE messages (
  id text PRIMARY KEY,
  ticket_id text NOT NULL REFERENCES tickets (id),
  author text NOT NULL,
  body text NOT NULL,
  sent_at text NOT NULL
);
