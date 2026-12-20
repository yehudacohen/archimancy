import { mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const suites = ['sdk-resolution', 'local-http'] as const;
type Suite = typeof suites[number];

/** The real metadata proof stamps directories up to the filesystem root.
 * Fixtures under the shared temp directory would observe other workers' writes.
 * Establish both suite directories before opening any proof. Each test removes
 * its own temporary root after use. */
export async function neutralBuildCacheDirectory(suite: Suite, prefix: string): Promise<string> {
  const cache = process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches') : join(homedir(), '.cache');
  const fixtures = join(cache, 'archimancy-test-fixtures', 'build-cache');
  await Promise.all(suites.map(name => mkdir(join(fixtures, name), { recursive: true, mode: 0o700 })));
  const parent = await realpath(join(fixtures, suite));
  return mkdtemp(join(parent, prefix));
}
