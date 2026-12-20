CREATE TABLE archimancy_authority_audit (
  application text NOT NULL, id text NOT NULL, document jsonb NOT NULL,
  occurred_at timestamptz NOT NULL, PRIMARY KEY (application, id)
);
--> statement-breakpoint
DO $guard$ BEGIN
  IF EXISTS (SELECT 1 FROM legacy_rows) THEN
    RAISE EXCEPTION 'explicit retained conversion required';
  END IF;
END $guard$;
