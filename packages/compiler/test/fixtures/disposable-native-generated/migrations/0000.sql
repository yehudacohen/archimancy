CREATE TABLE disposable_native_parents (
  id text PRIMARY KEY,
  label text NOT NULL,
  principal_id text NOT NULL DEFAULT NULLIF(current_setting('archimancy.principal.id', true), ''),
  revision text NOT NULL
);
CREATE TABLE disposable_native_children (
  id text PRIMARY KEY,
  parent_id text NOT NULL,
  label text NOT NULL CHECK (label <> 'invalid'),
  principal_id text NOT NULL DEFAULT NULLIF(current_setting('archimancy.principal.id', true), ''),
  revision text NOT NULL
);
