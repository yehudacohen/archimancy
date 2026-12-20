import * as s3 from "@distilled.cloud/aws/s3";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import { type ApplicationAwsNativeProviderOptions, applicationAwsNativeAuthority } from "./aws-native-resources.js";

export interface ApplicationPostgresBackupSource {
  readonly generation: number;
  readonly backupId: string;
}

export interface ApplicationPostgresBackupCatalog {
  readonly generations: readonly number[];
  readonly newest?: ApplicationPostgresBackupSource;
}

export interface ApplicationBarmanArchive {
  list(prefix: string, delimiter?: "/"): Promise<{
    readonly prefixes: readonly string[];
    readonly objects: readonly { readonly key: string; readonly size: number }[];
  }>;
  readMetadata(key: string): Promise<string | undefined>;
}

const backupIdPattern = /^\d{8}T\d{6}$/u;
const walPattern = /^[0-9A-F]{24}$/u;
const baseFile = /^data\.tar(?:\.(?:gz|bz2|snappy|zst|lz4))?$/u;
const compression = ["gz", "bz2", "snappy", "zst", "lz4"];
const maxMetadataBytes = 1024 * 1024;

export function applicationS3BarmanArchive(authority: ApplicationAwsNativeProviderOptions, bucket: string): ApplicationBarmanArchive {
  const layer = Layer.mergeAll(applicationAwsNativeAuthority(authority), FetchHttpClient.layer);
  const target = { Bucket: bucket, ExpectedBucketOwner: authority.accountId };
  return {
    list: async (prefix, delimiter) => {
      const prefixes: string[] = [];
      const objects: { key: string; size: number }[] = [];
      let token: string | undefined;
      do {
        const page = await Effect.runPromise(s3.listObjectsV2({
          ...target,
          Prefix: prefix,
          ...(delimiter ? { Delimiter: delimiter } : {}),
          ...(token ? { ContinuationToken: token } : {}),
        }).pipe(Effect.provide(layer), Effect.timeout("30 seconds")));
        for (const { Prefix } of page.CommonPrefixes ?? []) {
          if (Prefix !== undefined) prefixes.push(Prefix);
        }
        for (const { Key, Size } of page.Contents ?? []) {
          if (Key !== undefined && Size !== undefined) objects.push({ key: Key, size: Size });
        }
        if (page.IsTruncated && (!page.NextContinuationToken || page.NextContinuationToken === token)) {
          throw new Error(`POSTGRES_BACKUP_LIST_INCOMPLETE: S3 did not advance the listing for ${prefix}.`);
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return { prefixes, objects };
    },
    readMetadata: (key) => Effect.runPromise(Effect.gen(function* () {
      const object = yield* s3.getObject({ ...target, Key: key, Range: `bytes=0-${maxMetadataBytes}` }).pipe(
        Effect.catchTag("NoSuchKey", () => Effect.succeed(undefined)),
      );
      if (!object?.Body) return undefined;
      const chunks = yield* Stream.runCollect(object.Body);
      const buffer = Buffer.concat(chunks);
      return buffer.length <= maxMetadataBytes ? buffer.toString("utf8") : undefined;
    }).pipe(
      Effect.provide(layer),
      Effect.timeout("30 seconds"),
    )),
  };
}

type BackupVerification = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** Check the inclusive WAL range recorded in Barman's completed base backup. */
export async function verifyApplicationBarmanBackup(
  archive: ApplicationBarmanArchive,
  serverPrefix: string,
  backupId: string,
  final?: { readonly beginWal: string; readonly endWal: string; readonly switchedWal: string },
): Promise<BackupVerification> {
  if (!backupIdPattern.test(backupId)) return { ok: false, reason: "invalid Barman backup ID" };
  const base = `${serverPrefix}/base/${backupId}/`;
  const { objects } = await archive.list(base);
  if (!objects.some(({ key, size }) => size > 0 && baseFile.test(key.slice(base.length)))) {
    return { ok: false, reason: "base data archive is missing" };
  }
  if (!objects.some(({ key, size }) => key === `${base}backup.info` && size > 0)) return { ok: false, reason: "backup.info is missing" };
  const metadata = await archive.readMetadata(`${base}backup.info`);
  const fields = new Map<string, string>();
  for (const line of metadata?.split(/\r?\n/u) ?? []) {
    const equals = line.indexOf("=");
    if (equals > 0) fields.set(line.slice(0, equals), line.slice(equals + 1));
  }
  if (fields.get("status") !== "DONE") return { ok: false, reason: "Barman has no completed backup metadata" };
  const begin = fields.get("begin_wal") ?? "";
  const end = fields.get("end_wal") ?? "";
  if (final && (final.beginWal !== begin || final.endWal !== end)) {
    return { ok: false, reason: "Barman WAL range disagrees with the completed CNPG Backup" };
  }
  const segmentBytes = Number(fields.get("xlog_segment_size"));
  const perLog = 0x1_0000_0000 / segmentBytes;
  if (!Number.isInteger(perLog) || segmentBytes < 1024 * 1024 || segmentBytes > 1024 * 1024 * 1024) {
    return { ok: false, reason: "backup has no valid PostgreSQL WAL segment size" };
  }
  const timeline = begin.slice(0, 8);
  const ordinal = (wal: string) => {
    if (!walPattern.test(wal) || timeline === "00000000" || !wal.startsWith(timeline)) return NaN;
    const segment = Number.parseInt(wal.slice(16), 16);
    return segment < perLog ? Number.parseInt(wal.slice(8, 16), 16) * perLog + segment : NaN;
  };
  const first = ordinal(begin);
  const last = ordinal(end);
  const switched = final ? ordinal(final.switchedWal) : last;
  if (![first, last, switched].every(Number.isFinite) || first > last || switched < last) {
    return { ok: false, reason: "backup and WAL switch do not define an ordered range on one timeline" };
  }
  const hex = (value: number) => value.toString(16).toUpperCase().padStart(8, "0");
  let logPrefix = "";
  let archived = new Map<string, number>();
  for (let index = first; index <= switched; index += 1) {
    const log = timeline + hex(Math.floor(index / perLog));
    const prefix = `${serverPrefix}/wals/${log}/`;
    if (logPrefix !== prefix) {
      const { objects: segments } = await archive.list(prefix);
      archived = new Map(segments.map(({ key, size }) => [key, size]));
      logPrefix = prefix;
    }
    const wal = log + hex(index % perLog);
    const key = prefix + wal;
    if (archived.get(key) !== segmentBytes && !compression.some((ext) => (archived.get(`${key}.${ext}`) ?? 0) > 0)) {
      return { ok: false, reason: `WAL segment ${wal} is missing from the archive` };
    }
  }
  return { ok: true };
}

export async function catalogApplicationBarmanBackups(options: {
  readonly archive: ApplicationBarmanArchive;
  readonly prefix: string;
  readonly cluster: string;
  readonly generation?: number;
  readonly backupId?: string;
  readonly excluded?: readonly ApplicationPostgresBackupSource[];
  readonly report: (line: string) => void;
}): Promise<ApplicationPostgresBackupCatalog> {
  const { archive, prefix, cluster, generation, backupId, excluded, report } = options;
  const root = `${prefix}/${cluster}-g`;
  const { prefixes } = await archive.list(`${prefix}/`, "/");
  const generations = prefixes.flatMap((path) => {
    if (!path.startsWith(root)) return [];
    const suffix = path.slice(root.length);
    const number = Number(suffix.slice(0, -1));
    return /^[1-9]\d*\/$/u.test(suffix) && Number.isSafeInteger(number) ? [number] : [];
  }).sort((left, right) => left - right);
  for (const current of generations.slice().reverse()) {
    if (generation !== undefined && generation !== current) continue;
    const server = root + current;
    const base = `${server}/base/`;
    const { prefixes: backups } = await archive.list(base, "/");
    const ids = backups.map((path) => path.slice(base.length, -1)).filter((id) => backupIdPattern.test(id)).sort().reverse();
    if (ids.length === 0) report(`Skipping Postgres generation ${current}: no base backups.`);
    for (const id of ids) {
      if (backupId !== undefined && backupId !== id) continue;
      if (excluded?.some((candidate) => candidate.generation === current && candidate.backupId === id)) {
        report(`Skipping Postgres generation ${current} backup ${id}: excluded by the platform profile.`);
        continue;
      }
      const verification = await verifyApplicationBarmanBackup(archive, server, id);
      if (verification.ok) return { generations, newest: { generation: current, backupId: id } };
      report(`Skipping Postgres generation ${current} backup ${id}: ${verification.reason}.`);
    }
  }
  return { generations };
}
