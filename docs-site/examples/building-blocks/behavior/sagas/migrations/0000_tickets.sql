CREATE TABLE tickets (
  id text PRIMARY KEY,
  customer_id text NOT NULL,
  subject text NOT NULL,
  status text NOT NULL DEFAULT 'open'
);
