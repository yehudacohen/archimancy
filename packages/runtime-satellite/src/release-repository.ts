import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { canonicalize } from '@tufjs/canonical-json';
import { Key, Metadata, MetadataKind, MetaFile, Root, Signature, Snapshot, TargetFile, Targets, Timestamp } from '@tufjs/models';
import { compareSatelliteVersions } from './release-version.js';

/**
 * The satellite release repository (design 2.4, 3.7 T11-T13, G17): TUF
 * metadata (root, targets, snapshot, timestamp) with consistent snapshots,
 * written next to the artifacts in the hub's release object store.
 *
 * Everything here runs in the build and release pipeline, never in a hub
 * runtime: the hub holds no release-signing key. The signers are the
 * pipeline's (a KMS or HSM in CI, an offline key for root); `createSatelliteReleaseDevSigner`
 * is for tests and local development only.
 */
export interface SatelliteReleaseSigner {
  /** TUF key id: SHA-256 of the canonical public key. */
  readonly keyId: string;
  /** Raw Ed25519 public key, hex. */
  readonly publicKey: string;
  sign(data: Uint8Array): Uint8Array | Promise<Uint8Array>;
}

export interface SatelliteReleaseSigners {
  readonly root: SatelliteReleaseSigner;
  readonly targets: SatelliteReleaseSigner;
  readonly snapshot: SatelliteReleaseSigner;
  readonly timestamp: SatelliteReleaseSigner;
}

/** Where the pipeline writes the repository: an object store's `put`/`get` (the hub's release store). */
export interface SatelliteReleaseStorage {
  put(request: { readonly key: string; readonly body: Uint8Array | string; readonly contentType: string }): Promise<unknown>;
  get(key: string): Promise<Uint8Array | undefined>;
}

export type SatelliteReleaseDistribution = 'download' | 'app-store';

/** What the targets role says about a release artifact (`custom.archimancy`). */
export interface SatelliteReleaseTargetInfo {
  readonly kind: 'release';
  readonly satellite: string;
  readonly version: string;
  readonly platform: string;
  readonly channel: string;
  readonly fileName: string;
  readonly distribution: SatelliteReleaseDistribution;
  readonly storeUrl?: string;
  /** The targets version that published it; a rollback instruction holds back releases published before it. */
  readonly published: number;
  /** Target paths of the release's SBOM and build provenance, signed by the same targets role. */
  readonly sbom: string;
  readonly provenance: string;
}

/** A signed instruction to move installs on a channel and platform back to an older release (3.3, T12). */
export interface SatelliteRollbackInstruction {
  readonly format: 'archimancy.satellite-rollback/v1';
  readonly satellite: string;
  readonly channel: string;
  readonly platform: string;
  readonly toVersion: string;
  /** Raises with every instruction; a satellite honours each one once. */
  readonly sequence: number;
  readonly reason: string;
  readonly issuedAt: string;
}

export const satelliteReleaseLifetimes = Object.freeze({ rootDays: 365, targetsDays: 90, snapshotDays: 30, timestampDays: 2 });

const specVersion = '1.0.31';
const day = 24 * 60 * 60 * 1_000;

/** The repository's object-store prefix for one satellite. */
export function satelliteReleasePrefix(satellite: string): string {
  if (!/^[a-z][a-z0-9-]{0,62}$/u.test(satellite)) throw new Error(`Unexpected satellite name ${satellite}.`);
  return `satellites/${satellite}/releases`;
}

/** A target path: `<channel>/<platform>/<version>/<file>`. */
export function satelliteReleaseTargetPath(release: { readonly channel: string; readonly platform: string; readonly version: string; readonly fileName: string }): string {
  for (const part of [release.channel, release.platform, release.version]) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u.test(part)) throw new Error(`Unexpected release path segment ${part}.`);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(release.fileName)) throw new Error(`Unexpected release file name ${release.fileName}.`);
  return `${release.channel}/${release.platform}/${release.version}/${release.fileName}`;
}

export function satelliteRollbackTargetPath(channel: string, platform: string): string {
  return `${channel}/${platform}/rollback.json`;
}

/** An Ed25519 signer over a private key held by the pipeline. */
export function satelliteReleaseSigner(privateKey: KeyObject): SatelliteReleaseSigner {
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Release keys are Ed25519.');
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' });
  const publicKey = Buffer.from(String(jwk.x), 'base64url').toString('hex');
  return Object.freeze({
    keyId: satelliteReleaseKeyId(publicKey),
    publicKey,
    sign: (data: Uint8Array) => sign(null, data, privateKey),
  });
}

/** A new random key, for tests and local development only. A release channel's keys live in the pipeline. */
export function createSatelliteReleaseDevSigner(): SatelliteReleaseSigner {
  return satelliteReleaseSigner(generateKeyPairSync('ed25519').privateKey);
}

/** Reads a PKCS #8 PEM key, for a pipeline that keeps its key as a CI secret. */
export function satelliteReleaseSignerFromPem(pem: string): SatelliteReleaseSigner {
  return satelliteReleaseSigner(createPrivateKey(pem));
}

/** Writes version 1 of every role. Refuses a repository that already has a root. */
export async function initializeSatelliteReleaseRepository(input: {
  readonly storage: SatelliteReleaseStorage;
  readonly satellite: string;
  readonly signers: SatelliteReleaseSigners;
  readonly now: Date;
}): Promise<{ readonly root: string }> {
  const repository = repositoryOf(input.storage, input.satellite);
  if (await repository.read('metadata/1.root.json')) throw new Error(`The release repository for ${input.satellite} already exists.`);
  // One key per role, threshold 1. Root is the pipeline's offline key; it signs only root metadata.
  const root = new Metadata(new Root({ version: 1, specVersion, expires: expiry(input.now, satelliteReleaseLifetimes.rootDays), consistentSnapshot: true }));
  for (const role of ['root', 'targets', 'snapshot', 'timestamp'] as const) root.signed.addKey(tufKey(input.signers[role]), role);
  const rootJson = await signed(root, input.signers.root);
  await repository.write('metadata/1.root.json', rootJson);
  const targets = new Metadata(new Targets({ version: 1, specVersion, expires: expiry(input.now, satelliteReleaseLifetimes.targetsDays), targets: {} }));
  await writeChain(repository, input.signers, targets, input.now, { snapshotVersion: 1, timestampVersion: 1 });
  return { root: rootJson };
}

/**
 * Publishes one built artifact for a platform and channel, with its SBOM and
 * build provenance, and signs new targets, snapshot and timestamp metadata.
 * A channel only moves forward: a version at or below the channel's newest
 * for that platform is refused (going back is `issueSatelliteRollbackInstruction`).
 */
export async function publishSatelliteRelease(input: {
  readonly storage: SatelliteReleaseStorage;
  readonly satellite: string;
  readonly signers: Omit<SatelliteReleaseSigners, 'root'>;
  readonly release: {
    readonly version: string;
    readonly platform: string;
    readonly channel: string;
    readonly fileName: string;
    readonly bytes: Uint8Array;
    readonly distribution?: SatelliteReleaseDistribution;
    readonly storeUrl?: string;
  };
  readonly sbom: object;
  readonly provenance: object;
  readonly now: Date;
}): Promise<{ readonly path: string; readonly sha256: string; readonly targetsVersion: number }> {
  const repository = repositoryOf(input.storage, input.satellite);
  const current = await currentChain(repository);
  const { release } = input;
  const path = satelliteReleaseTargetPath(release);
  const newest = Object.values(current.targets.signed.targets)
    .map(target => releaseInfo(target))
    .filter((info): info is SatelliteReleaseTargetInfo => info !== undefined && info.channel === release.channel && info.platform === release.platform)
    .map(info => info.version)
    .sort(compareSatelliteVersions)
    .at(-1);
  if (newest && compareSatelliteVersions(release.version, newest) <= 0) {
    throw new Error(`Release ${release.version} is not newer than ${newest} on ${release.channel}/${release.platform}.`);
  }
  const targets = nextTargets(current.targets, input.now);
  const attachment = (kind: 'sbom' | 'provenance') => `${release.channel}/${release.platform}/${release.version}/${release.fileName}.${kind}.json`;
  const files: { readonly path: string; readonly bytes: Uint8Array; readonly contentType: string; readonly custom?: object }[] = [
    { path: attachment('sbom'), bytes: Buffer.from(JSON.stringify(input.sbom)), contentType: 'application/json' },
    { path: attachment('provenance'), bytes: Buffer.from(JSON.stringify(input.provenance)), contentType: 'application/json' },
    {
      path,
      bytes: release.bytes,
      contentType: 'application/octet-stream',
      custom: {
        archimancy: {
          kind: 'release',
          satellite: input.satellite,
          version: release.version,
          platform: release.platform,
          channel: release.channel,
          fileName: release.fileName,
          distribution: release.distribution ?? 'download',
          ...(release.storeUrl ? { storeUrl: release.storeUrl } : {}),
          published: targets.signed.version,
          sbom: attachment('sbom'),
          provenance: attachment('provenance'),
        } satisfies SatelliteReleaseTargetInfo,
      },
    },
  ];
  for (const file of files) {
    const target = await putTarget(repository, file.path, file.bytes, file.contentType, file.custom);
    targets.signed.addTarget(target);
  }
  await writeChain(repository, input.signers, targets, input.now, {
    snapshotVersion: current.snapshot.signed.version + 1,
    timestampVersion: current.timestamp.signed.version + 1,
  });
  return { path, sha256: sha256(release.bytes), targetsVersion: targets.signed.version };
}

/**
 * Signs an instruction that moves a channel and platform back to an older,
 * published release. Installs never downgrade on their own; this is the only
 * way (design 3.3, T12).
 */
export async function issueSatelliteRollbackInstruction(input: {
  readonly storage: SatelliteReleaseStorage;
  readonly satellite: string;
  readonly signers: Omit<SatelliteReleaseSigners, 'root'>;
  readonly channel: string;
  readonly platform: string;
  readonly toVersion: string;
  readonly reason: string;
  readonly now: Date;
}): Promise<SatelliteRollbackInstruction> {
  const repository = repositoryOf(input.storage, input.satellite);
  const current = await currentChain(repository);
  const published = Object.values(current.targets.signed.targets)
    .map(target => releaseInfo(target))
    .some(info => info?.channel === input.channel && info.platform === input.platform && info.version === input.toVersion);
  if (!published) throw new Error(`Release ${input.toVersion} was never published on ${input.channel}/${input.platform}.`);
  const targets = nextTargets(current.targets, input.now);
  const instruction: SatelliteRollbackInstruction = {
    format: 'archimancy.satellite-rollback/v1',
    satellite: input.satellite,
    channel: input.channel,
    platform: input.platform,
    toVersion: input.toVersion,
    sequence: targets.signed.version,
    reason: input.reason,
    issuedAt: input.now.toISOString(),
  };
  targets.signed.addTarget(await putTarget(repository, satelliteRollbackTargetPath(input.channel, input.platform), Buffer.from(JSON.stringify(instruction)), 'application/json'));
  await writeChain(repository, input.signers, targets, input.now, {
    snapshotVersion: current.snapshot.signed.version + 1,
    timestampVersion: current.timestamp.signed.version + 1,
  });
  return instruction;
}

/** Re-signs the timestamp before it expires; the pipeline runs this on a schedule. Without it, clients see a freeze and stop. */
export async function refreshSatelliteReleaseTimestamp(input: {
  readonly storage: SatelliteReleaseStorage;
  readonly satellite: string;
  readonly signer: SatelliteReleaseSigner;
  readonly now: Date;
}): Promise<{ readonly version: number }> {
  const repository = repositoryOf(input.storage, input.satellite);
  const current = await currentChain(repository);
  const timestamp = new Metadata(new Timestamp({
    version: current.timestamp.signed.version + 1,
    specVersion,
    expires: expiry(input.now, satelliteReleaseLifetimes.timestampDays),
    snapshotMeta: current.timestamp.signed.snapshotMeta,
  }));
  await repository.write('metadata/timestamp.json', await signed(timestamp, input.signer));
  return { version: timestamp.signed.version };
}

/** The `custom.archimancy` of a release target, if it is one. */
export function releaseInfo(target: TargetFile): SatelliteReleaseTargetInfo | undefined {
  const custom = target.custom.archimancy;
  if (typeof custom !== 'object' || custom === null || Array.isArray(custom)) return undefined;
  const info: Record<string, unknown> = { ...custom };
  const text = (name: string) => typeof info[name] === 'string' && info[name] !== '';
  if (info.kind !== 'release' || !['satellite', 'version', 'platform', 'channel', 'fileName', 'sbom', 'provenance'].every(text)) return undefined;
  if (info.distribution !== 'download' && info.distribution !== 'app-store') return undefined;
  if (typeof info.published !== 'number' || !Number.isSafeInteger(info.published)) return undefined;
  return Object.freeze({
    kind: 'release',
    satellite: String(info.satellite),
    version: String(info.version),
    platform: String(info.platform),
    channel: String(info.channel),
    fileName: String(info.fileName),
    distribution: info.distribution,
    ...(text('storeUrl') ? { storeUrl: String(info.storeUrl) } : {}),
    published: info.published,
    sbom: String(info.sbom),
    provenance: String(info.provenance),
  });
}

interface Repository {
  read(path: string): Promise<Uint8Array | undefined>;
  write(path: string, body: Uint8Array | string, contentType?: string): Promise<void>;
}

function repositoryOf(storage: SatelliteReleaseStorage, satellite: string): Repository {
  const prefix = satelliteReleasePrefix(satellite);
  return {
    read: path => storage.get(`${prefix}/${path}`),
    async write(path, body, contentType = 'application/json') {
      await storage.put({ key: `${prefix}/${path}`, body, contentType });
    },
  };
}

async function currentChain(repository: Repository) {
  const timestamp = Metadata.fromJSON(MetadataKind.Timestamp, await readJson(repository, 'metadata/timestamp.json'));
  const snapshotVersion = timestamp.signed.snapshotMeta.version;
  const snapshot = Metadata.fromJSON(MetadataKind.Snapshot, await readJson(repository, `metadata/${snapshotVersion}.snapshot.json`));
  const targetsVersion = snapshot.signed.meta['targets.json']?.version;
  if (!targetsVersion) throw new Error('The snapshot names no targets metadata.');
  const targets = Metadata.fromJSON(MetadataKind.Targets, await readJson(repository, `metadata/${targetsVersion}.targets.json`));
  return { timestamp, snapshot, targets };
}

function nextTargets(current: Metadata<Targets>, now: Date): Metadata<Targets> {
  return new Metadata(new Targets({
    version: current.signed.version + 1,
    specVersion,
    expires: expiry(now, satelliteReleaseLifetimes.targetsDays),
    targets: { ...current.signed.targets },
  }));
}

/** Signs targets, then a snapshot naming it, then a timestamp naming the snapshot. */
async function writeChain(
  repository: Repository,
  signers: Omit<SatelliteReleaseSigners, 'root'>,
  targets: Metadata<Targets>,
  now: Date,
  versions: { readonly snapshotVersion: number; readonly timestampVersion: number },
): Promise<void> {
  await repository.write(`metadata/${targets.signed.version}.targets.json`, await signed(targets, signers.targets));
  const snapshot = new Metadata(new Snapshot({
    version: versions.snapshotVersion,
    specVersion,
    expires: expiry(now, satelliteReleaseLifetimes.snapshotDays),
    meta: { 'targets.json': new MetaFile({ version: targets.signed.version }) },
  }));
  const snapshotJson = await signed(snapshot, signers.snapshot);
  await repository.write(`metadata/${snapshot.signed.version}.snapshot.json`, snapshotJson);
  const timestamp = new Metadata(new Timestamp({
    version: versions.timestampVersion,
    specVersion,
    expires: expiry(now, satelliteReleaseLifetimes.timestampDays),
    snapshotMeta: new MetaFile({ version: snapshot.signed.version, length: Buffer.byteLength(snapshotJson), hashes: { sha256: sha256(Buffer.from(snapshotJson)) } }),
  }));
  await repository.write('metadata/timestamp.json', await signed(timestamp, signers.timestamp));
}

async function putTarget(repository: Repository, path: string, bytes: Uint8Array, contentType: string, custom?: object): Promise<TargetFile> {
  const digest = sha256(bytes);
  const slash = path.lastIndexOf('/');
  // Consistent snapshots: the stored name carries the digest, so a published file is never replaced in place.
  await repository.write(`targets/${path.slice(0, slash + 1)}${digest}.${path.slice(slash + 1)}`, bytes, contentType);
  return new TargetFile({
    path,
    length: bytes.byteLength,
    hashes: { sha256: digest },
    ...(custom ? { unrecognizedFields: { custom: JSON.parse(JSON.stringify(custom)) } } : {}),
  });
}

async function signed(metadata: Metadata<Root | Targets | Snapshot | Timestamp>, signer: SatelliteReleaseSigner): Promise<string> {
  const bytes = Buffer.from(canonicalize(metadata.signed.toJSON()));
  const signature = Buffer.from(await signer.sign(bytes)).toString('hex');
  metadata.signatures[signer.keyId] = new Signature({ keyID: signer.keyId, sig: signature });
  return JSON.stringify(metadata.toJSON());
}

function tufKey(signer: SatelliteReleaseSigner): Key {
  return new Key({ keyID: signer.keyId, keyType: 'ed25519', scheme: 'ed25519', keyVal: { public: signer.publicKey } });
}

function satelliteReleaseKeyId(publicKey: string): string {
  return createHash('sha256').update(canonicalize({ keytype: 'ed25519', scheme: 'ed25519', keyval: { public: publicKey } })).digest('hex');
}

async function readJson(repository: Repository, path: string) {
  const bytes = await repository.read(path);
  if (!bytes) throw new Error(`The release repository has no ${path}; initialize it first.`);
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

function expiry(now: Date, days: number): string {
  return new Date(now.getTime() + days * day).toISOString().replace(/\.\d{3}Z$/u, 'Z');
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
