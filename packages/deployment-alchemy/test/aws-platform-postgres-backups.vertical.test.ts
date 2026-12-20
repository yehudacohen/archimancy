import { expect, test } from 'vitest';
import { type ApplicationBarmanArchive, catalogApplicationBarmanBackups } from '../src/aws-platform-postgres-backups.js';

const prefix = 'postgres/catalog';
const files = new Map<string, string>();
const archive: ApplicationBarmanArchive = {
  list: async (prefix, delimiter) => {
    const prefixes = new Set<string>();
    const objects: { key: string; size: number }[] = [];
    for (const [key, content] of files) {
      if (!key.startsWith(prefix)) continue;
      const folder = delimiter ? key.indexOf(delimiter, prefix.length) : -1;
      if (folder >= 0) prefixes.add(key.slice(0, folder + 1));
      else objects.push({ key, size: content.length });
    }
    return { prefixes: [...prefixes], objects };
  },
  readMetadata: async (key) => files.get(key),
};

function base(generation: number, id: string, begin: string, end: string) {
  const base = `${prefix}/catalog-g${generation}/base/${id}`;
  files.set(`${base}/data.tar.gz`, 'base archive');
  files.set(`${base}/backup.info`, `status=DONE\nbegin_wal=${begin}\nend_wal=${end}\nxlog_segment_size=67108864\n`);
}

function wal(generation: number, segment: string, suffix = '.gz') {
  files.set(`${prefix}/catalog-g${generation}/wals/${segment.slice(0, 16)}/${segment}${suffix}`, 'archived content');
}

test('chooses the newest complete backup across WAL rollover, ignoring partial and quarantined backups', async () => {
  // 64 MiB segments give 64 per logical WAL file, so 3F rolls into the next file.
  const first = '00000003000000090000003F';
  const middle = '000000030000000A00000000';
  const end = '000000030000000A00000001';
  const closing = '000000030000000A00000002';
  const older = '20260101T010000';
  const good = '20260102T020000';
  const incomplete = '20260102T030000';
  const excluded = '20260102T040000';
  base(1, older, first, first);
  wal(1, first);
  base(2, good, first, end);
  base(2, incomplete, first, closing);
  base(2, excluded, first, end);
  wal(2, first);
  wal(2, end);
  wal(2, closing, '.partial.gz');
  // A failed provision can leave a generation with WAL and no base backup.
  wal(3, first);
  const skipped: string[] = [];
  const options = {
    archive, prefix, cluster: 'catalog', excluded: [{ generation: 2, backupId: excluded }],
    report: (line: string) => skipped.push(line),
  };
  expect(await catalogApplicationBarmanBackups(options)).toEqual({
    generations: [1, 2, 3], newest: { generation: 1, backupId: older },
  });
  expect(skipped).toContain(`Skipping Postgres generation 2 backup ${good}: WAL segment ${middle} is missing from the archive.`);
  wal(2, middle);
  expect(await catalogApplicationBarmanBackups(options)).toEqual({
    generations: [1, 2, 3], newest: { generation: 2, backupId: good },
  });
  expect(skipped).toContain(`Skipping Postgres generation 2 backup ${incomplete}: WAL segment ${closing} is missing from the archive.`);
  expect(skipped).toContain(`Skipping Postgres generation 2 backup ${excluded}: excluded by the platform profile.`);
  expect(await catalogApplicationBarmanBackups({ ...options, generation: 2, backupId: incomplete })).toEqual({ generations: [1, 2, 3] });
});
