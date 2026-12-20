CREATE TABLE catalog_entries (
  id text PRIMARY KEY,
  title text NOT NULL,
  topic text NOT NULL
);
--> statement-breakpoint
INSERT INTO catalog_entries (id, title, topic) VALUES
  ('entry-river', 'River', 'geography'),
  ('entry-lake', 'Lake', 'geography'),
  ('entry-prism', 'Prism', 'optics');
