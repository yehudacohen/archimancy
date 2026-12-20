import type { ArtifactBuildOutput } from '../src/bundling/artifact-build-cache.js';
import { chmod, link, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { createPrivateArtifactOutputPublisher, type ArtifactOutputPlacementPin } from '../src/bundling/artifact-output-publisher.js';
import { decodeArtifactOutputPlacementDescription, describeArtifactOutputPlacement } from '../src/bundling/artifact-output-placement.js';

const input = '/private/neutral-build';
const outputs = [
  { path: join(input, 'entry.mjs'), mode: 0o600, contents: Buffer.from('export const neutral=1;') },
  { path: join(input, 'assets/data.json'), mode: 0o644, contents: Buffer.from('{"neutral":true}') },
] satisfies [ArtifactBuildOutput, ArtifactBuildOutput];
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'neutral-build-readback-')), root = join(home, 'outputs');
  const first = await createPrivateArtifactOutputPublisher(root);
  const placement = await first.publish(input, join(input, 'entry.mjs'), outputs);
  await first.close();
  const publisher = await createPrivateArtifactOutputPublisher(root);
  return { home, root, placement, publisher,
    pointer: join(root, placement.digest.slice(7) + '.json'),
    async close() { await publisher.close(); await rm(home, { recursive: true, force: true }); } };
}

it('reopens by opaque UUID after owner close without supplying original bytes, and issues a new pin origin', async () => {
  const f = await fixture();
  try {
    const reopened = await f.publisher.reopen(f.placement.reference);
    expect(reopened).toEqual(f.placement); expect(reopened).not.toBe(f.placement);
    if (!reopened) throw Error('NEUTRAL_OUTPUT_MISSING');
    await expect(f.publisher.pin(f.placement)).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_INVALID');
    const pin = await f.publisher.pin(reopened);
    try {
      await pin.assertCurrent();
      expect(await readFile(reopened.entrypoint, 'utf8')).toBe('export const neutral=1;');
      await expect(f.publisher.close()).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_PINNED');
      await pin.assertCurrent();
    } finally { pin.release(); }
    expect(await f.publisher.reopen(randomUUID())).toBeUndefined();
  } finally { await f.close(); }
});

it.each(['../outputs', '', 'object-' + randomUUID(), randomUUID().toUpperCase()])('rejects noncanonical reference %j', async reference => {
  const f = await fixture();
  try { await expect(f.publisher.reopen(reference)).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_INVALID'); }
  finally { await f.close(); }
});

it.each(['bytes', 'extra', 'symlink', 'hardlink', 'mode'])('full readback refuses changed selected %s, preserving all stored bytes', async change => {
  const f = await fixture();
  try {
    if (change === 'bytes') await writeFile(f.placement.entrypoint, 'export const neutral=2;');
    if (change === 'extra') await writeFile(join(f.placement.directory, 'extra'), 'preserve', { mode: 0o600 });
    if (change === 'symlink') {
      await rm(f.placement.entrypoint); await symlink(join(f.placement.directory, 'assets/data.json'), f.placement.entrypoint);
    }
    if (change === 'hardlink') await link(f.placement.entrypoint, join(f.home, 'held-link'));
    if (change === 'mode') await chmod(f.placement.entrypoint, 0o666);
    const expected = ['symlink', 'hardlink', 'mode'].includes(change)
      ? 'ARTIFACT_OUTPUT_PUBLICATION_INVALID' : 'ARTIFACT_OUTPUT_PLACEMENT_CHANGED';
    await expect(f.publisher.reopen(f.placement.reference)).rejects.toThrow(expected);
    expect((await readdir(f.root)).includes('object-' + f.placement.reference)).toBe(true);
  } finally { await f.close(); }
});

it.each(['checksum', 'traversal', 'unknown-field', 'missing-field', 'duplicate-key', 'wrong-pointer', 'oversized', 'symlink'])('refuses malformed or changed pointer %s', async change => {
  const f = await fixture();
  try {
    const original = await readFile(f.pointer, 'utf8');
    if (change === 'checksum') await writeFile(f.pointer, original.replace(f.placement.digest, 'sha256:' + '0'.repeat(64)));
    if (change === 'traversal') await writeFile(f.pointer, original.replace('entry.mjs', '../entry.mjs'));
    if (change === 'unknown-field') await writeFile(f.pointer, original.replace('{"version":1,', '{"unknown":true,"version":1,'));
    if (change === 'missing-field') await writeFile(f.pointer, original.replace('"version":1,', ''));
    if (change === 'duplicate-key') await writeFile(f.pointer, original.replace('{"version":1,', '{"version":1,"version":1,'));
    if (change === 'wrong-pointer') { await rm(f.pointer); await writeFile(join(f.root, '0'.repeat(64) + '.json'), original, { mode: 0o600 }); }
    if (change === 'oversized') await writeFile(f.pointer, 'x'.repeat(128 * 1024 + 1));
    if (change === 'symlink') { await rm(f.pointer); await symlink(f.placement.entrypoint, f.pointer); }
    await expect(f.publisher.reopen(f.placement.reference)).rejects.toThrow();
  } finally { await f.close(); }
});

it('enforces the current reader policy rather than trusting the previous publisher quota', async () => {
  const home = await mkdtemp(join(tmpdir(), 'neutral-build-policy-')), root = join(home, 'outputs');
  const first = await createPrivateArtifactOutputPublisher(root);
  const placement = await first.publish(input, join(input, 'entry.mjs'), outputs);
  await first.close();
  const reader = await createPrivateArtifactOutputPublisher(root, {
    maximumPlacements: 1, maximumStoredBytes: 65536, maximumOutputBytes: 1, maximumOutputs: 1,
  });
  try { await expect(reader.reopen(placement.reference)).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_INVALID'); }
  finally { await reader.close(); await rm(home, { recursive: true, force: true }); }
});

it('keeps publication scan bounded, refuses an orphan without a pointer and preserves unknown members', async () => {
  const f = await fixture();
  try {
    await rm(f.pointer);
    expect(await f.publisher.reopen(f.placement.reference)).toBeUndefined();
    const unknown = join(f.root, 'foreign'); await writeFile(unknown, 'preserve', { mode: 0o600 });
    await expect(f.publisher.reopen(f.placement.reference)).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_INVALID');
    expect(await readFile(unknown, 'utf8')).toBe('preserve');
  } finally { await f.close(); }
});

it('applies fresh pointer and full-byte checks again under the reopened pin', async () => {
  const f = await fixture();
  try {
    const placement = await f.publisher.reopen(f.placement.reference);
    if (!placement) throw Error('NEUTRAL_OUTPUT_MISSING');
    const pin = await f.publisher.pin(placement);
    try {
      await writeFile(join(placement.directory, 'assets/data.json'), '{"neutral":null}');
      await expect(pin.assertCurrent()).rejects.toThrow('ARTIFACT_OUTPUT_PLACEMENT_CHANGED');
    } finally { pin.release(); }
  } finally { await f.close(); }
});

it('withholds readback admitted after close while joining already admitted readback', async () => {
  const f = await fixture();
  try {
    const reading = f.publisher.reopen(f.placement.reference), closing = f.publisher.close();
    await expect(f.publisher.reopen(f.placement.reference)).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_INVALID');
    expect(await reading).toEqual(f.placement); await closing;
  } finally { await f.close(); }
});

it('canonical descriptor decoding authenticates metadata consistency, not files or nominal placements', () => {
  const description = describeArtifactOutputPlacement(input, join(input, 'entry.mjs'), outputs);
  const decoded = decodeArtifactOutputPlacementDescription(JSON.stringify(description));
  expect(decoded).toEqual(description); expect(decoded).not.toBe(description);
  expect(Object.isFrozen(decoded.entries[0])).toBe(true);
  expect(() => decodeArtifactOutputPlacementDescription(JSON.stringify({ ...description, logicalBytes: 0 }))).toThrow('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
});

it.each(['stored-bytes', 'placements'])('enforces actual retained store %s without eviction', async bound => {
  const home = await mkdtemp(join(tmpdir(), 'neutral-build-store-bound-')), root = join(home, 'outputs');
  const first = await createPrivateArtifactOutputPublisher(root);
  const placement = await first.publish(input, join(input, 'entry.mjs'), outputs);
  if (bound === 'placements') await first.publish(input, join(input, 'entry.mjs'), [
    { ...outputs[0], contents: Buffer.from('export const neutral=2;') },
  ]);
  await first.close();
  const reader = await createPrivateArtifactOutputPublisher(root, {
    maximumPlacements: 1, maximumStoredBytes: bound === 'stored-bytes' ? 1 : 65536,
    maximumOutputBytes: 1024, maximumOutputs: 4,
  });
  try {
    await expect(reader.reopen(placement.reference)).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_INVALID');
    expect(await readFile(placement.entrypoint, 'utf8')).toBe('export const neutral=1;');
  } finally { await reader.close(); await rm(home, { recursive: true, force: true }); }
});

it.each(['parent', 'absolute', 'backslash', 'empty-segment', 'duplicate', 'file-parent', 'absent-entry', 'negative-size', 'mode', 'digest', 'unknown-row-field'])(
  'rejects checksum-consistent invalid descriptor %s before filesystem readback', change => {
    const original = describeArtifactOutputPlacement(input, join(input, 'entry.mjs'), outputs);
    const entries = original.entries.map(row => ({ ...row }));
    let entrypoint = original.entrypoint;
    const row = entries[0]; if (!row) throw Error('NEUTRAL_ENTRY_MISSING');
    if (change === 'parent') row.path = '../outside';
    if (change === 'absolute') row.path = '/outside';
    if (change === 'backslash') row.path = 'assets\\\\outside';
    if (change === 'empty-segment') row.path = 'assets//outside';
    if (change === 'duplicate') entries.push({ ...row });
    if (change === 'file-parent') entries.push({ ...row, path: row.path + '/child' });
    if (change === 'absent-entry') entrypoint = 'absent';
    if (change === 'negative-size') row.bytes = -1;
    if (change === 'mode') row.mode = 0o777;
    if (change === 'digest') row.digest = 'untrusted';
    const metadata = change === 'unknown-row-field' ? entries.map(entry => ({ ...entry, unknown: true })) : entries;
    const digest = 'sha256:' + createHash('sha256').update(JSON.stringify({ version: 1, entrypoint, entries: metadata })).digest('hex');
    const encoded = JSON.stringify({ digest, entrypoint,
      logicalBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0), entries: metadata });
    expect(() => decodeArtifactOutputPlacementDescription(encoded)).toThrow('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
  });

it('preserves the original borrowed pin shape without inventing a UUID or adopting it into the publisher', async () => {
  const f = await fixture();
  try {
    const borrowed: ArtifactOutputPlacementPin = Object.freeze({
      placement: Object.freeze({ directory: f.placement.directory, entrypoint: f.placement.entrypoint, digest: f.placement.digest }),
      async assertCurrent() { /* Inert contract control; no borrowed toolchain API is selected. */ },
      release() { /* The actual borrower retains its separate original parent-writer lifetime. */ },
    });
    expect(Object.hasOwn(borrowed.placement, 'reference')).toBe(false);
    await expect(f.publisher.pin(borrowed.placement)).rejects.toThrow('ARTIFACT_OUTPUT_PUBLICATION_INVALID');
    const reopened = await f.publisher.reopen(f.placement.reference);
    expect(reopened?.reference).toBe(f.placement.reference);
    if (!reopened) throw Error('NEUTRAL_OUTPUT_MISSING');
    const issued = await f.publisher.pin(reopened);
    try { await issued.assertCurrent(); } finally { issued.release(); }
  } finally { await f.close(); }
});
