// Source prepared only; no execution occurred here.
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createApplicationLocalS3Artifacts, readApplicationLocalS3Artifacts } from '../src/local-s3-artifacts.js';

it.each([undefined, null, false, 0, ''])('preserves falsy authority failure after private config creation without rotating: %j', async sentinel => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-s3-partial-fence-')));
  const directory = join(root, 'selected');
  let calls = 0;
  try {
    const result = await createApplicationLocalS3Artifacts(directory, async () => {
      // Fourth fence is after the exclusive s3.json write, before startup-file creation.
      if (++calls === 4) throw sentinel;
    }).then(() => ({ resolved: true, cause: undefined }), cause => ({ resolved: false, cause }));
    expect(result.resolved).toBe(false);
    expect(result.cause).toBe(sentinel);
    const before = await readFile(join(directory, 's3.json'));
    await expect(lstat(join(directory, 'entrypoint.sh'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(createApplicationLocalS3Artifacts(directory, async () => {})).rejects.toThrow('PRESERVE_OUTCOME');
    await expect(readApplicationLocalS3Artifacts(directory, async () => {})).rejects.toThrow('NO_REGENERATION');
    expect(await readFile(join(directory, 's3.json'))).toEqual(before);
  } finally { await rm(root, { recursive: true, force: true }); }
});
