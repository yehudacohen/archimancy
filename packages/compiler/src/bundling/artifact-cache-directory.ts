const invalid = () => new Error('Artifact byte cache custody or encoding is invalid.');

/** @internal Streaming own-store quota scan. The producer supplies its real
 * directory descriptor; no application reader or persisted callable enters it.
 * Unknown members disable writes without deletion or automatic adoption. */
export async function visitArtifactCacheDirectory(maximumEntries: number,
  read: () => Promise<string | undefined>, inspect: (name: string) => Promise<void>): Promise<void> {
  if (!Number.isSafeInteger(maximumEntries) || maximumEntries < 0) throw invalid();
  const maximumBlobs = maximumEntries * 32;
  if (!Number.isSafeInteger(maximumBlobs)) throw invalid();
  let count = 0, blobs = 0, lockSeen = false;
  for (;;) {
    const name = await read(); if (name === undefined) return;
    if (name === '.write-lock') { if (lockSeen) throw invalid(); lockSeen = true; continue; }
    if (/^[a-f0-9]{64}\.blob$/u.test(name)) {
      if (++blobs > maximumBlobs) throw invalid();
    } else if (!/^[a-f0-9]{64}\.json$/u.test(name) || ++count > maximumEntries) throw invalid();
    await inspect(name);
  }
}
