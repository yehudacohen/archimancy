import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Scratch parent for fixtures that must resolve the workspace's packages, so
 * they cannot live under the system temp directory. It is the gitignored
 * `.archimancy-tmp/` folder, so a run that is interrupted before its own cleanup
 * leaves nothing in the repository root or in `git status`.
 */
export async function workspaceScratchRoot(): Promise<string> {
  const root = join(process.cwd(), '.archimancy-tmp');
  await mkdir(root, { recursive: true });
  return root;
}
