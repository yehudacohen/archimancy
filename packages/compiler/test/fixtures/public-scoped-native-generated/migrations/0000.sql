CREATE TABLE neutral_public_scoped_records (
  id text PRIMARY KEY,
  opaque_id text NOT NULL,
  scope text NOT NULL,
  label text NOT NULL
);
CREATE TABLE neutral_public_scoped_audits (
  id text PRIMARY KEY,
  record_id text NOT NULL,
  scope text NOT NULL,
  label text NOT NULL
);
