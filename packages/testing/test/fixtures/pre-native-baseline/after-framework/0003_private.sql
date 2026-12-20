CREATE TYPE pre_native_custody_state AS ENUM ('initial');
--> statement-breakpoint
ALTER TYPE pre_native_custody_state ADD VALUE 'prepared';
--> statement-breakpoint
CREATE TABLE migration_prepared_value (value pre_native_custody_state NOT NULL);
INSERT INTO migration_prepared_value VALUES ('prepared');
DO $privacy$ BEGIN
  IF EXISTS (SELECT 1 FROM migration_control WHERE id = 'abort-after-framework') THEN
    RAISE EXCEPTION 'controlled phase failure';
  END IF;
  IF EXISTS (SELECT 1 FROM migration_control WHERE id = 'probe-private') THEN
    CREATE VIEW leaked_receipts AS SELECT receipt_id FROM archimancy_disposable_private.command_receipts;
  END IF;
  IF EXISTS (SELECT 1 FROM migration_control WHERE id = 'forge-ledger-after') THEN
    INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('forged-after-adoption', 0);
    -- A retry without the custody precondition would rerun the immutable
    -- ordinary audit-table CREATE and fail there, rather than at ledger admission.
    DELETE FROM archimancy_migration_history WHERE migration_key = '0002_native.sql';
  END IF;
  IF EXISTS (SELECT 1 FROM migration_control WHERE id = 'forge-prefix-after') THEN
    IF to_regclass('public.archimancy_migration_adoption_sources') IS NOT NULL THEN
      UPDATE archimancy_migration_adoption_sources SET source_digest = 'forged-after-adoption' WHERE source_key = '0000_rows.sql';
    ELSE
      UPDATE archimancy_migration_history SET digest = 'forged-after-adoption' WHERE migration_key = '0000_rows.sql';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM migration_control WHERE id = 'missing-target-after') THEN
    IF to_regclass('public.archimancy_migration_adoption_sources') IS NOT NULL THEN
      DELETE FROM archimancy_migration_adoption_sources WHERE source_key = '0002_native.sql';
    ELSE
      DELETE FROM archimancy_migration_history WHERE migration_key = '0002_native.sql';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM migration_control WHERE id = 'changed-target-after') THEN
    IF to_regclass('public.archimancy_migration_adoption_sources') IS NOT NULL THEN
      UPDATE archimancy_migration_adoption_sources SET source_digest = 'changed-target' WHERE source_key = '0002_native.sql';
    ELSE
      UPDATE archimancy_migration_history SET digest = 'changed-target' WHERE migration_key = '0002_native.sql';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM migration_control WHERE id = 'missing-framework-after') THEN
    DELETE FROM archimancy_migration_history WHERE migration_kind = 'framework';
  END IF;
  IF EXISTS (SELECT 1 FROM migration_control WHERE id = 'changed-framework-after') THEN
    UPDATE archimancy_migration_history SET digest = 'changed-framework' WHERE migration_kind = 'framework';
  END IF;
END $privacy$;
