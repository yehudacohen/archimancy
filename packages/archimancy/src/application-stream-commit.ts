/**
 * PostgreSQL identity sequences allocate before commit. Public stream readers
 * therefore synchronize on this per-contract frontier so a lower sequence can
 * never commit after a reader has advanced past a higher one.
 */
export function applicationPublicStreamCommitScope(name: string, version: string): string {
  return `archimancy:public-stream-commit:v1:${name}:${version}`;
}

/**
 * One retention runner per public stream contract. Retention takes this key,
 * never the commit scope: it deletes only rows older than every in-flight
 * append, so trimming never has to wait for, or hold up, a producer.
 */
export function applicationPublicStreamRetentionScope(name: string, version: string): string {
  return `archimancy:public-stream-retention:v1:${name}:${version}`;
}
