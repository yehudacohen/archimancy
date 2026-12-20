ALTER TABLE legacy_rows ADD COLUMN delivery text;
--> statement-breakpoint
DO $control$ BEGIN
  IF EXISTS (SELECT 1 FROM legacy_rows WHERE payload = 'forge-ledger') THEN
    INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('forged', 0);
  ELSIF EXISTS (SELECT 1 FROM legacy_rows WHERE payload = 'unknown-history') THEN
    CREATE TABLE archimancy_migration_history (digest text PRIMARY KEY);
  ELSIF EXISTS (SELECT 1 FROM legacy_rows WHERE payload = 'reject-historical') THEN
    INSERT INTO migration_control (id) VALUES ('historical-attempt');
    RAISE EXCEPTION 'controlled historical failure';
  ELSIF EXISTS (SELECT 1 FROM legacy_rows WHERE payload = 'probe-private-historical') THEN
    CREATE VIEW historical_receipt_leak AS SELECT * FROM archimancy_disposable_private.receipts;
  END IF;
END $control$;
