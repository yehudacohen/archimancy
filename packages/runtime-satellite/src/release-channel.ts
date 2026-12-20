import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Metadata, MetadataKind, type TargetFile } from '@tufjs/models';
import { LengthOrHashMismatchError, UnsignedMetadataError } from '@tufjs/models/dist/error.js';
import { BaseFetcher, Updater } from 'tuf-js';
import { BadVersionError, DownloadHTTPError, DownloadLengthMismatchError, ExpiredMetadataError, RepositoryError, RuntimeError } from 'tuf-js/dist/error.js';
import {
  releaseInfo,
  type SatelliteReleaseStorage,
  type SatelliteReleaseTargetInfo,
  type SatelliteRollbackInstruction,
  satelliteReleasePrefix,
  satelliteRollbackTargetPath,
} from './release-repository.js';
import { compareSatelliteVersions } from './release-version.js';

/**
 * The client side of the satellite release channel: `tuf-js` (the TUF
 * reference client for JavaScript) over the repository the pipeline signed.
 * It checks every role's signatures and thresholds against the trusted root,
 * refuses metadata older than what it trusted before (rollback) and expired
 * metadata (freeze), and verifies each download's length and digest.
 * Trusted metadata persists in `metadataDir`, so protection holds across runs.
 */
export interface SatelliteReleaseSource {
  /** A repository file by its path under the repository: `metadata/...` or `targets/...`. `undefined` when absent. */
  read(path: string): Promise<Uint8Array | undefined>;
}

export interface SatelliteVerifiedRelease {
  readonly info: SatelliteReleaseTargetInfo;
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

export interface SatelliteReleaseView {
  /** The trusted targets version: raises with every publication and rollback instruction. */
  readonly targetsVersion: number;
  readonly releases: readonly SatelliteVerifiedRelease[];
  /** The newest release for a platform and channel, if any. */
  latest(selection: { readonly platform: string; readonly channel: string }): SatelliteVerifiedRelease | undefined;
  /** The signed rollback instruction for a platform and channel, if one is published. */
  rollback(selection: { readonly platform: string; readonly channel: string }): Promise<SatelliteRollbackInstruction | undefined>;
  /** Downloads a release to `filePath` and verifies its length and digest against the signed targets. */
  download(release: SatelliteVerifiedRelease, filePath: string): Promise<string>;
  /** Reads a verified attachment (the SBOM or provenance) as JSON. */
  attachment(path: string): Promise<unknown>;
}

export type SatelliteReleaseChannelErrorCode =
  | 'SATELLITE_RELEASE_METADATA_EXPIRED'
  | 'SATELLITE_RELEASE_METADATA_ROLLBACK'
  | 'SATELLITE_RELEASE_SIGNATURE_INVALID'
  | 'SATELLITE_RELEASE_TARGET_INVALID'
  | 'SATELLITE_RELEASE_REPOSITORY_INVALID';

export class SatelliteReleaseChannelError extends Error {
  readonly code: SatelliteReleaseChannelErrorCode;
  constructor(code: SatelliteReleaseChannelErrorCode, message: string, options?: { readonly cause?: unknown }) {
    super(`${code}: ${message}`, options);
    this.name = 'SatelliteReleaseChannelError';
    this.code = code;
  }
}

const base = 'https://release-channel.invalid/';

/** A source over the release object store, for the hub (which serves what the pipeline wrote). */
export function satelliteReleaseSourceFromStorage(storage: Pick<SatelliteReleaseStorage, 'get'>, satellite: string): SatelliteReleaseSource {
  const prefix = satelliteReleasePrefix(satellite);
  return Object.freeze({ read: (path: string) => storage.get(`${prefix}/${path}`) });
}

/**
 * Opens the channel. `trustedRoot` is the root metadata the install trusts
 * first (shipped with the installer); later roots are reached only through
 * signed root rotation.
 */
export async function openSatelliteReleaseChannel(options: {
  readonly source: SatelliteReleaseSource;
  readonly metadataDir: string;
  readonly trustedRoot: string;
}): Promise<{ refresh(): Promise<SatelliteReleaseView> }> {
  await mkdir(options.metadataDir, { recursive: true, mode: 0o700 });
  const rootPath = join(options.metadataDir, 'root.json');
  if (!existsSync(rootPath)) await writeFile(rootPath, options.trustedRoot, { mode: 0o600 });
  const fetcher = new SourceFetcher(options.source);
  const targetDir = join(options.metadataDir, 'downloads');
  await mkdir(targetDir, { recursive: true, mode: 0o700 });

  return Object.freeze({
    async refresh(): Promise<SatelliteReleaseView> {
      // A new updater per refresh: it starts from the persisted trusted metadata, as the TUF client workflow does.
      const updater = new Updater({ metadataDir: options.metadataDir, metadataBaseUrl: `${base}metadata/`, targetBaseUrl: `${base}targets/`, targetDir, fetcher });
      await channelCall(() => updater.refresh());
      const targets = Metadata.fromJSON(MetadataKind.Targets, JSON.parse(await readFile(join(options.metadataDir, 'targets.json'), 'utf8')));
      const releases: SatelliteVerifiedRelease[] = [];
      for (const target of Object.values(targets.signed.targets)) {
        const info = releaseInfo(target);
        const sha256 = target.hashes.sha256;
        if (info && sha256) releases.push(Object.freeze({ info, path: target.path, sha256, size: target.length }));
      }
      const verifiedBytes = async (target: TargetFile) => {
        const file = join(targetDir, `${target.hashes.sha256 ?? 'target'}.verified`);
        await channelCall(() => updater.downloadTarget(target, file));
        return readFile(file);
      };
      const signedTarget = async (path: string) => channelCall(() => updater.getTargetInfo(path));
      return Object.freeze({
        targetsVersion: targets.signed.version,
        releases: Object.freeze(releases),
        latest(selection: { readonly platform: string; readonly channel: string }) {
          const candidates = releases.filter(release => release.info.platform === selection.platform && release.info.channel === selection.channel);
          return candidates.sort((left, right) => compareSatelliteVersions(left.info.version, right.info.version)).at(-1);
        },
        async rollback(selection: { readonly platform: string; readonly channel: string }) {
          const target = await signedTarget(satelliteRollbackTargetPath(selection.channel, selection.platform));
          if (!target) return undefined;
          const instruction = rollbackShape(JSON.parse((await verifiedBytes(target)).toString('utf8')));
          if (!instruction || instruction.channel !== selection.channel || instruction.platform !== selection.platform) {
            throw new SatelliteReleaseChannelError('SATELLITE_RELEASE_REPOSITORY_INVALID', 'The rollback instruction is malformed.');
          }
          return instruction;
        },
        async download(release: SatelliteVerifiedRelease, filePath: string) {
          const target = await signedTarget(release.path);
          if (!target) throw new SatelliteReleaseChannelError('SATELLITE_RELEASE_TARGET_INVALID', `${release.path} is not a signed target.`);
          return channelCall(() => updater.downloadTarget(target, filePath));
        },
        async attachment(path: string) {
          const target = await signedTarget(path);
          if (!target) throw new SatelliteReleaseChannelError('SATELLITE_RELEASE_TARGET_INVALID', `${path} is not a signed target.`);
          return JSON.parse((await verifiedBytes(target)).toString('utf8'));
        },
      });
    },
  });
}

class SourceFetcher extends BaseFetcher {
  readonly #source: SatelliteReleaseSource;
  constructor(source: SatelliteReleaseSource) {
    super();
    this.#source = source;
  }

  async fetch(url: string): Promise<NodeJS.ReadableStream> {
    if (!url.startsWith(base)) throw new DownloadHTTPError(`Unexpected release URL ${url}`, 404);
    const bytes = await this.#source.read(decodeURIComponent(url.slice(base.length)));
    // A missing file is a 404: the client stops looking for newer roots there.
    if (!bytes) throw new DownloadHTTPError('Not found', 404);
    return Readable.from([Buffer.from(bytes)]);
  }
}

async function channelCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof SatelliteReleaseChannelError) throw error;
    if (error instanceof ExpiredMetadataError) throw new SatelliteReleaseChannelError('SATELLITE_RELEASE_METADATA_EXPIRED', 'Release metadata expired; the channel may be frozen.', { cause: error });
    if (error instanceof BadVersionError) throw new SatelliteReleaseChannelError('SATELLITE_RELEASE_METADATA_ROLLBACK', 'Release metadata is older than what was trusted before.', { cause: error });
    if (error instanceof UnsignedMetadataError) throw new SatelliteReleaseChannelError('SATELLITE_RELEASE_SIGNATURE_INVALID', 'Release metadata is not signed by its role.', { cause: error });
    if (error instanceof LengthOrHashMismatchError || error instanceof DownloadLengthMismatchError) throw new SatelliteReleaseChannelError('SATELLITE_RELEASE_TARGET_INVALID', 'A download or metadata file does not match its signed length and digest.', { cause: error });
    if (error instanceof RepositoryError) throw new SatelliteReleaseChannelError('SATELLITE_RELEASE_REPOSITORY_INVALID', error.message, { cause: error });
    // tuf-js 4.1.0 wraps snapshot and targets failures in a RuntimeError that keeps only the inner message.
    if (error instanceof RuntimeError && /^Unable to load (?:snapshot|targets)/u.test(error.message)) {
      const inner = error.message;
      const code: SatelliteReleaseChannelErrorCode = /signed by|no signature|failed to verify/u.test(inner) ? 'SATELLITE_RELEASE_SIGNATURE_INVALID'
        : /expired/iu.test(inner) ? 'SATELLITE_RELEASE_METADATA_EXPIRED'
          : /version/iu.test(inner) ? 'SATELLITE_RELEASE_METADATA_ROLLBACK'
            : /length|hash/iu.test(inner) ? 'SATELLITE_RELEASE_TARGET_INVALID'
              : 'SATELLITE_RELEASE_REPOSITORY_INVALID';
      throw new SatelliteReleaseChannelError(code, 'Release metadata failed verification.', { cause: error });
    }
    throw error;
  }
}

function rollbackShape(value: unknown): SatelliteRollbackInstruction | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record: Record<string, unknown> = { ...value };
  if (record.format !== 'archimancy.satellite-rollback/v1' || typeof record.sequence !== 'number') return undefined;
  for (const name of ['satellite', 'channel', 'platform', 'toVersion', 'reason', 'issuedAt']) if (typeof record[name] !== 'string') return undefined;
  return Object.freeze({
    format: 'archimancy.satellite-rollback/v1',
    satellite: String(record.satellite),
    channel: String(record.channel),
    platform: String(record.platform),
    toVersion: String(record.toVersion),
    sequence: record.sequence,
    reason: String(record.reason),
    issuedAt: String(record.issuedAt),
  });
}
