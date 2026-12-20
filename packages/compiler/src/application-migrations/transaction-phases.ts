/**
 * Drizzle's explicit statement boundaries let enum additions commit before a
 * later statement uses the new value. This is not a general SQL splitter.
 * Prefix statements stay with the addition, so a newly created enum also exists
 * when its ALTER TYPE runs. Source files without such additions remain atomic.
 */
export function applicationMigrationTransactionPhases(sql: string): {
  readonly preparations: readonly string[];
  readonly remaining: string;
} {
  const separator = '--> statement-breakpoint';
  const preparations: string[] = [];
  let pending: string[] = [];
  for (const statement of sql.split(separator)) {
    pending.push(statement);
    if (enumValueAddition.test(statement)) {
      preparations.push(pending.join(separator));
      pending = [];
    }
  }
  return { preparations, remaining: pending.join(separator) };
}

// Recognize a complete ordinary ALTER TYPE ADD VALUE statement only. The
// explicit Drizzle delimiter has the same meaning as in its migration reader;
// function bodies or arbitrary SQL must not be split on semicolons.
const enumValueAddition = /^(?:\s|--[^\r\n]*(?:\r?\n|$))*ALTER\s+TYPE\s+(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_]*)(?:\s*\.\s*(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_]*))?\s+ADD\s+VALUE\s+(?:IF\s+NOT\s+EXISTS\s+)?'(?:[^']|'')*'(?:\s+(?:BEFORE|AFTER)\s+'(?:[^']|'')*')?\s*;\s*$/iu;
