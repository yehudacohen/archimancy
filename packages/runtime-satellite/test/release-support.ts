import { satelliteReleaseProvenance, satelliteReleaseSbom, sha256Hex } from '../src/release-attestation.js';
import {
  createSatelliteReleaseDevSigner,
  initializeSatelliteReleaseRepository,
  publishSatelliteRelease,
  type SatelliteReleaseSigners,
} from '../src/release-repository.js';

/** The release object store: what the pipeline writes and the hub reads and signs links for. */
export function objectStore() {
  const objects = new Map<string, Uint8Array>();
  const signed: { key: string; ttlSeconds?: number }[] = [];
  return {
    objects,
    signed,
    async put(request: { readonly key: string; readonly body: Uint8Array | string; readonly contentType: string }) {
      objects.set(request.key, typeof request.body === 'string' ? Buffer.from(request.body) : request.body);
      return { key: request.key };
    },
    async get(key: string) { return objects.get(key); },
    async signDownload(request: { readonly key: string; readonly ttlSeconds?: number }) {
      signed.push(request);
      return { method: 'GET' as const, url: `https://objects.test/${request.key}`, expiresAt: '2026-12-06T00:15:00.000Z', headers: {}, object: { store: 'releases', key: request.key } };
    },
  };
}

export const satellite = 'field';
export const days = (count: number) => count * 24 * 60 * 60 * 1_000;

/** A release pipeline: dev keys (tests only), a repository, and a publish helper with an SBOM and provenance. */
export async function pipeline(options: { readonly now?: Date } = {}) {
  const store = objectStore();
  const signers: SatelliteReleaseSigners = {
    root: createSatelliteReleaseDevSigner(),
    targets: createSatelliteReleaseDevSigner(),
    snapshot: createSatelliteReleaseDevSigner(),
    timestamp: createSatelliteReleaseDevSigner(),
  };
  const now = options.now ?? new Date();
  const { root } = await initializeSatelliteReleaseRepository({ storage: store, satellite, signers, now });
  const publish = async (version: string, publishOptions: { readonly platform?: string; readonly now?: Date; readonly signers?: SatelliteReleaseSigners; readonly distribution?: 'download' | 'app-store' } = {}) => {
    const bytes = Buffer.from(`satellite binary ${version}`);
    const artifact = { fileName: 'field', sha256: sha256Hex(bytes) };
    const sbom = satelliteReleaseSbom({ satellite, version, artifact, components: [{ name: 'tuf-js', version: '4.1.0', source: 'registry', integrity: 'sha512-AAAA' }], createdAt: now });
    const provenance = satelliteReleaseProvenance({
      satellite, version, platform: publishOptions.platform ?? 'linux-x64', channel: 'stable', artifact, sbomSha256: sha256Hex(JSON.stringify(sbom)),
      source: { repository: 'git+https://git.example.test/hub.git', commit: 'a'.repeat(40) }, lockfileSha256: 'b'.repeat(64),
      builder: { id: 'https://ci.example.test/release' }, invocationId: `run-${version}`, startedOn: now, finishedOn: now,
    });
    return publishSatelliteRelease({
      storage: store, satellite, signers: publishOptions.signers ?? signers, now: publishOptions.now ?? now, sbom, provenance,
      release: { version, platform: publishOptions.platform ?? 'linux-x64', channel: 'stable', fileName: 'field', bytes, ...(publishOptions.distribution ? { distribution: publishOptions.distribution, storeUrl: 'https://apps.example.test/field' } : {}) },
    });
  };
  return { store, signers, root, publish, now };
}

