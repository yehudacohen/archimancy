import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { ArtifactWitnessSession, revalidateArtifactFileWitnesses } from '../src/bundling/artifact-build-witnesses.js';

it.each(['probe', 'link', 'virtual', 'resolution'])('rechecks an existing %s at the exact shared cap but refuses a new coordinate', kind => {
  const session = new ArtifactWitnessSession({ maximumWitnesses: 1, maximumReadBytes: 1024 });
  const record = (key: string, changed = false) => {
    if (kind === 'probe') session.probe(key, !changed, changed ? 'absent' : 'file');
    else if (kind === 'link') session.link(key, changed ? '/neutral/other' : '/neutral/original');
    else if (kind === 'virtual') session.transformed(key, changed ? 'changed' : 'original');
    else session.resolution(key, changed ? 'changed' : 'original');
  };
  record('/neutral/existing'); record('/neutral/existing');
  expect(session.snapshot().ineligible).toEqual([]);
  record('/neutral/existing', true);
  expect(session.snapshot().ineligible).toContain(kind === 'probe' ? 'probe-changed' : kind === 'link' ? 'symlink-changed' : kind === 'virtual' ? 'virtual-changed' : 'resolution-changed');
  record('/neutral/new');
  expect(session.snapshot().ineligible).toContain('witness-bound');
  expect(session.observation().bound).toEqual({ limit: 'session-count', observed: 1, incoming: 1, maximum: 1 });
});

it('rereads existing sync and async file witnesses at the cap, preserving actual change checks and cumulative byte charges', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-witness-capacity-')), file = join(root, 'source.js');
  try {
    await writeFile(file, 'one');
    const session = new ArtifactWitnessSession({ maximumWitnesses: 1, maximumReadBytes: 12 });
    session.file(file, 'one'); await session.observeFile(file, 3); session.file(file, 'one');
    expect(session.observation()).toMatchObject({ files: 1, observedBytes: 9, incomplete: false });
    expect(await revalidateArtifactFileWitnesses(session.snapshot())).toBeUndefined();
    await writeFile(file, 'two'); await session.observeFile(file, 3);
    expect(session.snapshot().ineligible).toContain('input-changed');
    await session.observeFile(file, 3);
    expect(session.observation().bound).toEqual({ limit: 'session-bytes', observed: 12, incoming: 3, maximum: 12 });
    expect(session.observation().observedBytes).toBe(15);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps the first bound immutable, path-free and independent of later failures', () => {
  const session = new ArtifactWitnessSession();
  session.bound('native-resolution-metadata-bytes', 4194300, 10, 4194304);
  session.bound('native-file-bytes', 0, 17000000, 16777216);
  session.resolution('PRIVATE_QUERY', 'PRIVATE_OUTCOME');
  const observation = session.observation();
  expect(observation.bound).toEqual({ limit: 'native-resolution-metadata-bytes', observed: 4194300, incoming: 10, maximum: 4194304 });
  expect(Object.isFrozen(observation.bound)).toBe(true);
  expect(JSON.stringify(observation)).not.toContain('PRIVATE');
  expect(session.snapshot().resolutions).toHaveLength(0);
});
