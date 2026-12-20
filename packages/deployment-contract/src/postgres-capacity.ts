/** PostgreSQL's startup limit; this is explicit provisioning intent, not a pool size. */
export function postgresConnectionCapacity(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  // Keep the default three superuser recovery slots available.
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 4 || value > 262143) {
    throw new Error('PostgreSQL maxConnections must be an integer between 4 and 262143.');
  }
  return value;
}
