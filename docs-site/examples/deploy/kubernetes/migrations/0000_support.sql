CREATE TABLE tickets (
  id text PRIMARY KEY,
  subject text NOT NULL,
  status text NOT NULL DEFAULT 'open'
);
CREATE TABLE messages (
  id text PRIMARY KEY,
  ticket_id text NOT NULL REFERENCES tickets (id),
  body text NOT NULL
);
