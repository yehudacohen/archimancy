import { randomUUID } from 'node:crypto';
import { lstat, rename, unlink, writeFile } from 'node:fs/promises';

/** Replace only a regular compiler-owned member, staging complete bytes beside it. */
export async function replaceRetainedGeneratedFile(path: string, bytes: Uint8Array | string, mode = 0o644): Promise<void> {
  try {
    const existing = await lstat(path);
    if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1
      || (process.getuid?.() !== undefined && existing.uid !== process.getuid())) {
      throw new Error('RETAINED_GENERATED_TARGET_INVALID');
    }
  } catch (cause) {
    if (!(cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT')) throw cause;
  }
  const temporary = `${path}.replace-${randomUUID()}`;
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode });
    await rename(temporary, path);
  } finally {
    // A failed cleanup cannot hide the original write/rename failure. A
    // uniquely named stage is never a published artifact or an input on retry.
    await unlink(temporary).catch(() => undefined);
  }
}
