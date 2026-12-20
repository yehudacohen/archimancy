import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { type ApplicationCredentialStoreWriter, type ApplicationSatelliteMe, type } from '@archimancy/archimancy';
import type { SatelliteRuntime } from './compose.js';
import { createFileCredentialStore, createKeychainCredentialStore } from './credentials.js';
import { createSatelliteHttpChannel, createSatelliteHttpEnrollmentChannel } from './http-channel.js';
import { readSatelliteInstallCertificate } from './install-certificate.js';
import { createSatelliteRequestSigner, enrollSatelliteInstall, satelliteInstallCertificateReference, satelliteInstallIdentity } from './install-client.js';
import { type SatelliteEntry, type StartSatelliteOptions, satelliteEntryHostPieces, startSatellite } from './start.js';

/**
 * How one install runs, from its install config file (design 2.4, 3.5). The
 * file names the hub and where the install keeps its state; who the install
 * is comes only from the certificate enrollment stores.
 */
export interface SatelliteInstallConfig {
  /** The hub's origin, for example `https://hub.example.test`. */
  readonly hub: string;
  /** Default `/satellites`, as the hub server serves it. */
  readonly basePath?: string;
  /** The install's data directory: the embedded store lives here. */
  readonly dataDirectory: string;
  /** Default: a `credentials` directory in the data directory. */
  readonly credentials?: { readonly kind: 'file'; readonly directory?: string } | { readonly kind: 'keychain'; readonly service: string };
  /** Install labels `context.me` shows; the hub's certificate claims add to them. */
  readonly labels?: Readonly<Record<string, string>>;
  /**
   * Sections for the release's host pieces, by the name each reads (devices
   * read `devices`: the machine's devices by the names the release uses). A
   * section is an object; the piece that reads it validates it at start, and
   * a section no piece of this release reads is reported and ignored.
   */
  readonly sections?: Readonly<Record<string, object>>;
}

export class SatelliteInstallConfigError extends Error {
  readonly code = 'SATELLITE_INSTALL_CONFIG_INVALID';
  constructor(message: string) {
    super(`SATELLITE_INSTALL_CONFIG_INVALID: ${message}`);
    this.name = 'SatelliteInstallConfigError';
  }
}

/** The config file path: `--config <path>`, else `ARCHIMANCY_SATELLITE_CONFIG`, else `satellite.json` beside the binary. */
export function satelliteInstallConfigPath(argv: readonly string[], env: Readonly<Record<string, string | undefined>>, executable: string): string {
  const flag = argv.indexOf('--config');
  if (flag >= 0) {
    const value = argv[flag + 1];
    if (!value) throw new SatelliteInstallConfigError('--config needs a path.');
    return resolve(value);
  }
  return resolve(env.ARCHIMANCY_SATELLITE_CONFIG ?? join(dirname(executable), 'satellite.json'));
}

const installConfigSchema = type({
  hub: 'string.url',
  'basePath?': /^\/.*/,
  dataDirectory: 'string > 0',
  'credentials?': type({ kind: "'file'", 'directory?': 'string > 0', '+': 'reject' }).or({ kind: "'keychain'", service: 'string > 0', '+': 'reject' }),
  'labels?': 'Record<string, string>',
  '+': 'reject',
});
const installConfigFields = new Set(['hub', 'basePath', 'dataDirectory', 'credentials', 'labels']);

/** Reads and checks an install config; relative paths resolve from the file's directory. */
export async function readSatelliteInstallConfig(path: string): Promise<SatelliteInstallConfig> {
  const text = await readFile(path, 'utf8').catch((error: unknown) => {
    throw new SatelliteInstallConfigError(`cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  });
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new SatelliteInstallConfigError(`${path} is not JSON.`); }
  const sections: Record<string, object> = {};
  const fields: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value && typeof value === 'object' && !Array.isArray(value) ? value : {})) {
    if (!installConfigFields.has(key) && field && typeof field === 'object' && !Array.isArray(field)) sections[key] = field;
    else fields[key] = field;
  }
  const config = installConfigSchema(value && typeof value === 'object' && !Array.isArray(value) ? fields : value);
  if (config instanceof type.errors) throw new SatelliteInstallConfigError(`${path}: ${config.summary}`);
  const local = (directory: string) => isAbsolute(directory) ? directory : resolve(dirname(path), directory);
  const credentials = config.credentials;
  return Object.freeze({
    hub: config.hub,
    ...(config.basePath ? { basePath: config.basePath } : {}),
    dataDirectory: local(config.dataDirectory),
    ...(credentials?.kind === 'keychain' ? { credentials: { kind: 'keychain' as const, service: credentials.service } } : {}),
    ...(credentials?.kind === 'file' ? { credentials: { kind: 'file' as const, ...(credentials.directory ? { directory: local(credentials.directory) } : {}) } } : {}),
    ...(config.labels ? { labels: Object.freeze({ ...config.labels }) } : {}),
    ...(Object.keys(sections).length > 0 ? { sections: Object.freeze(sections) } : {}),
  });
}

export interface SatelliteInstallIo {
  /** One JSON line per event: enrollment code, ready, stopped. */
  readonly log: (line: string) => void;
  readonly fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  readonly sleep?: (milliseconds: number) => Promise<void>;
}

export interface RunningSatelliteInstall {
  readonly install: string;
  readonly runtime: SatelliteRuntime;
  /** Whether this start enrolled the install. */
  readonly enrolled: boolean;
}

function credentialStore(config: SatelliteInstallConfig): Promise<ApplicationCredentialStoreWriter> | ApplicationCredentialStoreWriter {
  const credentials = config.credentials ?? { kind: 'file' as const };
  return credentials.kind === 'keychain'
    ? createKeychainCredentialStore({ service: credentials.service })
    : createFileCredentialStore({ directory: credentials.directory ?? join(config.dataDirectory, 'credentials') });
}

/**
 * Starts one install of a satellite release: enrolls through the device flow
 * on first start (printing the user code), then signs every hub request with
 * the stored key, starts the runtime with `context.me` from the certificate
 * and runs its loop until the runtime closes.
 */
export async function runSatelliteInstall(entry: SatelliteEntry, config: SatelliteInstallConfig, io: SatelliteInstallIo, options: Pick<StartSatelliteOptions, 'onError' | 'onRelay' | 'now'> = {}): Promise<RunningSatelliteInstall> {
  const { manifest } = entry;
  const address = { url: config.hub, satellite: manifest.name, ...(config.basePath ? { basePath: config.basePath } : {}), ...(io.fetch ? { fetch: io.fetch } : {}) };
  const credentials = await credentialStore(config);
  const enrolled = !await credentials.has(satelliteInstallCertificateReference);
  if (enrolled) {
    await enrollSatelliteInstall({
      satellite: manifest.name,
      channel: createSatelliteHttpEnrollmentChannel(address),
      credentials,
      onUserCode: ({ userCode, expiresIn }) => io.log(JSON.stringify({ event: 'archimancy-satellite-enrollment', satellite: manifest.name, userCode, expiresIn })),
      ...(io.sleep ? { sleep: io.sleep } : {}),
    });
  }
  const token = await credentials.resolve(satelliteInstallCertificateReference);
  const certificate = readSatelliteInstallCertificate(token);
  if (certificate.satellite !== manifest.name) throw new SatelliteInstallConfigError(`the stored certificate is for satellite ${certificate.satellite}, not ${manifest.name}.`);
  const identity = satelliteInstallIdentity(token);
  const scopeValue = (key: string | undefined) => {
    const value = key ? certificate.trustedContext[key] : undefined;
    return typeof value === 'string' ? value : undefined;
  };
  const workspace = scopeValue(manifest.scope?.workspace);
  const site = scopeValue(manifest.scope?.site);
  const me: ApplicationSatelliteMe = Object.freeze({
    install: Object.freeze({ id: certificate.install, release: manifest.release, labels: Object.freeze({ ...certificate.claims.labels, ...config.labels }), timezone: certificate.claims.timeZone }),
    operator: certificate.claims.operator,
    ...(workspace ? { workspace } : {}),
    ...(site ? { site } : {}),
  });
  const channel = createSatelliteHttpChannel({ ...address, release: manifest.release, signer: await createSatelliteRequestSigner({ credentials, ...(options.now ? { now: options.now } : {}) }) });
  const runtime = await startSatellite(entry, {
    install: identity,
    me,
    credentials,
    hub: { relay: channel, pull: channel },
    dataDirectory: config.dataDirectory,
    // The release's host pieces read their sections (devices: this machine's devices); a piece without its section refuses to start.
    ...(config.sections ? { sections: config.sections } : {}),
    ...options,
  });
  const read = new Set(satelliteEntryHostPieces(entry).flatMap(({ piece }) => piece.configuration ? [piece.configuration] : []));
  for (const section of Object.keys(config.sections ?? {}).filter(section => !read.has(section)).sort()) {
    io.log(JSON.stringify({ event: 'archimancy-satellite-config-section-unused', satellite: manifest.name, section }));
  }
  // An install runs its own loop (relay, pulls, local processors, schedules) until the runtime closes.
  await runtime.executor.start();
  return Object.freeze({ install: certificate.install, runtime, enrolled });
}

/**
 * The generated binary's main: reads the install config, runs the install,
 * prints a ready line and closes on SIGINT or SIGTERM. Errors print one line
 * and exit 1.
 */
export async function satelliteMain(entry: SatelliteEntry, process: Pick<NodeJS.Process, 'argv' | 'env' | 'execPath' | 'exit' | 'once'>): Promise<void> {
  const started = performance.now();
  const log = (line: string) => console.log(line);
  try {
    const config = await readSatelliteInstallConfig(satelliteInstallConfigPath(process.argv.slice(2), process.env, process.execPath));
    const running = await runSatelliteInstall(entry, config, { log }, {
      onError: (unit, error) => log(JSON.stringify({ event: 'archimancy-satellite-unit-error', unit, error: error instanceof Error ? error.message : String(error) })),
    });
    log(JSON.stringify({
      event: 'archimancy-satellite-ready', satellite: entry.manifest.name, release: entry.manifest.release, install: running.install,
      enrolled: running.enrolled, composed: running.runtime.composed, startMs: Math.round(performance.now() - started),
    }));
    const stop = async (signal: string) => {
      try {
        await running.runtime.close();
      } catch (error) {
        log(JSON.stringify({ event: 'archimancy-satellite-stop-failed', signal, error: error instanceof Error ? error.message : String(error) }));
        process.exit(1);
        return;
      }
      log(JSON.stringify({ event: 'archimancy-satellite-stopped', signal }));
      process.exit(0);
    };
    process.once('SIGINT', () => void stop('SIGINT'));
    process.once('SIGTERM', () => void stop('SIGTERM'));
  } catch (error) {
    log(JSON.stringify({ event: 'archimancy-satellite-failed', error: error instanceof Error ? error.message : String(error) }));
    process.exit(1);
  }
}
