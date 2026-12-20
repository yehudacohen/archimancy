import type { ApplicationSignedObjectIntent } from '@archimancy/archimancy';
import { openSatelliteReleaseChannel, type SatelliteVerifiedRelease, satelliteReleaseSourceFromStorage } from './release-channel.js';
import { type SatelliteReleaseDistribution, satelliteReleasePrefix } from './release-repository.js';

/**
 * The hub's `<satellite>.releases` (design 2.4, G17): the releases the
 * pipeline published, read through the same TUF verification the installs
 * use, and short-lived download links from the release object store's own
 * signer. The hub holds no release-signing key and writes nothing here.
 */
export interface SatelliteReleaseCatalog {
  latest(selection: { readonly platform: string; readonly channel: string }): Promise<SatelliteRelease | undefined>;
}

export interface SatelliteRelease {
  readonly satellite: string;
  readonly version: string;
  readonly platform: string;
  readonly channel: string;
  readonly fileName: string;
  readonly sha256: string;
  readonly size: number;
  readonly distribution: SatelliteReleaseDistribution;
  /** For `app-store` releases: where the platform's store lists the app. */
  readonly storeUrl?: string;
  /** A short-lived signed URL for a `download` release, from the release store's signer. */
  signDownload(options: { readonly expiresInSeconds: number }): Promise<{ readonly url: string; readonly expiresAt: string }>;
}

/** The release object store as the hub's runtime sees it: reads and signed download links. */
export interface SatelliteReleaseObjectStore {
  get(key: string): Promise<Uint8Array | undefined>;
  signDownload(request: { readonly key: string; readonly ttlSeconds?: number }): Promise<ApplicationSignedObjectIntent>;
}

export class SatelliteReleaseNotDownloadable extends Error {
  readonly code = 'SATELLITE_RELEASE_NOT_DOWNLOADABLE';
  constructor(version: string) {
    super(`SATELLITE_RELEASE_NOT_DOWNLOADABLE: release ${version} is distributed through an app store.`);
    this.name = 'SatelliteReleaseNotDownloadable';
  }
}

export async function createSatelliteReleaseCatalog(options: {
  readonly satellite: string;
  readonly storage: SatelliteReleaseObjectStore;
  /** The channel's first root metadata, as the installers ship it. */
  readonly trustedRoot: string;
  /** Where the hub keeps the metadata it trusts (rollback and freeze protection hold across restarts). */
  readonly metadataDir: string;
}): Promise<SatelliteReleaseCatalog> {
  const channel = await openSatelliteReleaseChannel({
    source: satelliteReleaseSourceFromStorage(options.storage, options.satellite),
    metadataDir: options.metadataDir,
    trustedRoot: options.trustedRoot,
  });
  const prefix = satelliteReleasePrefix(options.satellite);
  const release = (verified: SatelliteVerifiedRelease): SatelliteRelease => {
    const { info } = verified;
    const slash = verified.path.lastIndexOf('/');
    const key = `${prefix}/targets/${verified.path.slice(0, slash + 1)}${verified.sha256}.${verified.path.slice(slash + 1)}`;
    return Object.freeze({
      satellite: info.satellite,
      version: info.version,
      platform: info.platform,
      channel: info.channel,
      fileName: info.fileName,
      sha256: verified.sha256,
      size: verified.size,
      distribution: info.distribution,
      ...(info.storeUrl ? { storeUrl: info.storeUrl } : {}),
      async signDownload(signOptions: { readonly expiresInSeconds: number }) {
        if (info.distribution !== 'download') throw new SatelliteReleaseNotDownloadable(info.version);
        const intent = await options.storage.signDownload({ key, ttlSeconds: signOptions.expiresInSeconds });
        return { url: intent.url, expiresAt: intent.expiresAt };
      },
    });
  };
  return Object.freeze({
    async latest(selection: { readonly platform: string; readonly channel: string }) {
      const view = await channel.refresh();
      const newest = view.latest(selection);
      return newest ? release(newest) : undefined;
    },
  });
}
