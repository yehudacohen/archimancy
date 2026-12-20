// typecast-file-boundary: the private secrets document is revalidated field by field before use.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Public coordinates for rendering one owned Local identity stack's configuration; no secret values. */
export interface ApplicationLocalOryConfigurationInput {
  readonly directory: string;
  readonly identitySchema: string;
  readonly kratos: { readonly publicUrl: string; readonly adminUrl: string };
  readonly hydra?: { readonly publicUrl: string; readonly adminUrl: string };
  /** Loopback origin of the workload serving the application's identity routes (Hydra login and consent). */
  readonly identityRoutesOrigin?: string;
  /** Loopback origins a Kratos browser flow may return to, besides Kratos itself. */
  readonly returnOrigins: readonly string[];
}

/** @internal Generated once per stack and retained with its data; never in props, state or receipts. */
export interface ApplicationLocalOrySecrets {
  readonly cookie: string;
  readonly cipher: string;
  readonly system: string;
}

/** Where the rendered files are mounted inside each container, read-only. */
export const localOryConfigurationMount = '/etc/archimancy-ory';
/** The application's identity routes that Hydra uses for login and consent (`@archimancy/identity-ory`). */
const identityRoutesBasePath = '/__archimancy/v1/identity/oauth';
/**
 * The internal entry to the application's sign-in and registration pages
 * (`@archimancy/identity-ory`); it redirects to the public page, so this
 * configuration need not know the application's `publicRoutes.accountPath`.
 */
const accountRoutesBasePath = '/__archimancy/v1/identity/account';
const secret = /^[A-Za-z0-9_-]{43}$/u;

/** Fresh only: creates the private 0700 directory and its 0600 generated secrets. */
export async function createApplicationLocalOryArtifacts(directory: string, current: () => Promise<void>): Promise<ApplicationLocalOrySecrets> {
  try {
    await current();
    await privateDirectory(dirname(directory));
    await mkdir(directory, { mode: 0o700 });
    const secrets = { cookie: generated(), cipher: generated(), system: generated() };
    await writeFile(join(directory, 'secrets.json'), JSON.stringify(secrets), { mode: 0o600, flag: 'wx' });
    await current();
    return Object.freeze(secrets);
  } catch { throw new Error('LOCAL_ORY_ARTIFACTS_CREATION_FAILED'); }
}

/** Reads retained secrets, refusing any directory or file that is not this user's private regular entry. */
export async function readApplicationLocalOryArtifacts(directory: string, current: () => Promise<void>): Promise<ApplicationLocalOrySecrets> {
  try {
    await current();
    await privateDirectory(directory);
    const value: unknown = JSON.parse(await privateFile(join(directory, 'secrets.json')));
    const fields = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
    if (Object.keys(fields).sort().join(',') !== 'cipher,cookie,system'
      || !['cookie', 'cipher', 'system'].every(key => typeof fields[key] === 'string' && secret.test(fields[key]))) throw new Error('invalid');
    await current();
    return Object.freeze({ cookie: String(fields.cookie), cipher: String(fields.cipher), system: String(fields.system) });
  } catch { throw new Error('LOCAL_ORY_ARTIFACTS_INVALID'); }
}

/**
 * Renders Kratos (and Hydra) configuration for the current allocation into
 * 0600 files, replacing earlier renders atomically. Ports and origins may
 * change between starts; the secrets never do.
 */
export async function writeApplicationLocalOryConfiguration(input: ApplicationLocalOryConfigurationInput,
  secrets: ApplicationLocalOrySecrets, current: () => Promise<void>): Promise<void> {
  const rendered = applicationLocalOryConfiguration(input, secrets);
  try {
    await current();
    await privateDirectory(input.directory);
    for (const [name, content] of Object.entries(rendered)) {
      const target = join(input.directory, name), temporary = `${target}.${randomBytes(6).toString('hex')}.tmp`;
      await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
      await rename(temporary, target);
    }
    await current();
  } catch { throw new Error('LOCAL_ORY_CONFIGURATION_WRITE_FAILED'); }
}

/** Reprove the serving render during source planning without replacing files. */
export async function assertApplicationLocalOryConfigurationCurrent(input: ApplicationLocalOryConfigurationInput,
  secrets: ApplicationLocalOrySecrets, current: () => Promise<void>): Promise<void> {
  const rendered = applicationLocalOryConfiguration(input, secrets);
  await current();
  try {
    await privateDirectory(input.directory);
    for (const [name, expected] of Object.entries(rendered)) {
      if (await privateFile(join(input.directory, name), Buffer.byteLength(expected)) !== expected) {
        throw new Error('LOCAL_ORY_CONFIGURATION_DRIFT');
      }
    }
  } catch { throw new Error('LOCAL_ORY_CONFIGURATION_UPDATE_REQUIRES_ADMISSION'); }
  await current();
}

/** Pure rendering, exported for tests. Returns file name to content. */
export function applicationLocalOryConfiguration(input: ApplicationLocalOryConfigurationInput,
  secrets: ApplicationLocalOrySecrets): Readonly<Record<string, string>> {
  const origins = [input.kratos.publicUrl, input.kratos.adminUrl, input.hydra?.publicUrl, input.hydra?.adminUrl,
    input.identityRoutesOrigin, ...input.returnOrigins].filter((value): value is string => value !== undefined);
  if (!origins.every(loopback)
    || ![secrets.cookie, secrets.cipher, secrets.system].every(value => secret.test(value))) {
    throw new Error('LOCAL_ORY_CONFIGURATION_INVALID');
  }
  let schema: unknown;
  try { schema = JSON.parse(input.identitySchema); } catch { schema = undefined; }
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new Error('LOCAL_ORY_IDENTITY_SCHEMA_INVALID');
  if (input.hydra && !input.identityRoutesOrigin) throw new Error('LOCAL_ORY_IDENTITY_ROUTES_UNRESOLVED');
  const slash = (value: string) => `${value.replace(/\/$/u, '')}/`;
  const kratosPublic = slash(input.kratos.publicUrl);
  const returnTo = [...new Set([kratosPublic, ...[input.identityRoutesOrigin, ...input.returnOrigins]
    .filter((value): value is string => value !== undefined).map(slash)])];
  // Kratos serves no pages of its own: browser flows go to the application's
  // account pages on the workload serving its identity routes. Without such a
  // workload no browser can sign in, and Kratos keeps its defaults.
  const account = input.identityRoutesOrigin ? `${input.identityRoutesOrigin.replace(/\/$/u, '')}${accountRoutesBasePath}` : undefined;
  const page = (name: string) => account ? { ui_url: `${account}/${name}` } : {};
  const kratos = {
    dsn: 'sqlite:///var/lib/sqlite/kratos.sqlite?_fk=true',
    serve: { public: { base_url: kratosPublic, host: '0.0.0.0', port: 4433 },
      admin: { base_url: slash(input.kratos.adminUrl), host: '0.0.0.0', port: 4434 } },
    selfservice: {
      default_browser_return_url: returnTo[1] ?? kratosPublic, allowed_return_urls: returnTo,
      methods: { password: { enabled: true } },
      flows: {
        login: page('login'), error: page('error'),
        // A completed sign-up starts the person's session, as the account session form expects.
        registration: { ...page('registration'), after: { password: { hooks: [{ hook: 'session' }] } } },
      },
    },
    identity: { default_schema_id: 'default', schemas: [{ id: 'default', url: `file://${localOryConfigurationMount}/identity.schema.json` }] },
    // Kratos cipher secrets are exactly 32 characters.
    secrets: { cookie: [secrets.cookie], cipher: [secrets.cipher.slice(0, 32)] },
    session: { lifespan: '24h' },
    courier: { smtp: { connection_uri: 'smtp://127.0.0.1:1025/' } },
    log: { level: 'error', format: 'json', leak_sensitive_values: false },
  };
  const files: Record<string, string> = { 'kratos.json': JSON.stringify(kratos), 'identity.schema.json': JSON.stringify(schema) };
  if (input.hydra && input.identityRoutesOrigin) {
    const routes = `${input.identityRoutesOrigin.replace(/\/$/u, '')}${identityRoutesBasePath}`;
    const issuer = input.hydra.publicUrl.replace(/\/$/u, '');
    files['hydra.json'] = JSON.stringify({
      dsn: 'sqlite:///home/nonroot/hydra.sqlite?_fk=true',
      serve: { public: { port: 4444, host: '0.0.0.0' }, admin: { port: 4445, host: '0.0.0.0' }, cookies: { same_site_mode: 'Lax' } },
      urls: { self: { issuer, public: issuer, admin: input.hydra.adminUrl.replace(/\/$/u, '') },
        login: `${routes}/login`, consent: `${routes}/consent`, error: `${routes}/error` },
      secrets: { system: [secrets.system] },
      // Opaque tokens are introspected; RFC 8707 resource indicators set the audience.
      strategies: { access_token: 'opaque' },
      feature_flags: { resource_indicators_enabled: true },
      // Hydra's open-source build has no Client ID Metadata Documents, so MCP clients register dynamically.
      // Discovery advertises the registration endpoint only when it is named.
      oidc: { dynamic_client_registration: { enabled: true, default_scope: ['offline_access', 'openid'] } },
      webfinger: { oidc_discovery: { client_registration_url: `${issuer}/oauth2/register` } },
      log: { level: 'error', format: 'json', leak_sensitive_values: false },
    });
  }
  return Object.freeze(files);
}

function generated(): string { return randomBytes(32).toString('base64url'); }
function loopback(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}
async function privateDirectory(path: string): Promise<void> {
  const entry = await lstat(path);
  if (!entry.isDirectory() || entry.isSymbolicLink() || (entry.mode & 0o077) !== 0
    || (process.getuid && entry.uid !== process.getuid())) throw new Error('LOCAL_ORY_ARTIFACT_DIRECTORY_INVALID');
}
async function privateFile(path: string, maximumBytes = 4096): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const entry = await handle.stat();
    if (!entry.isFile() || (entry.mode & 0o777) !== 0o600 || (process.getuid && entry.uid !== process.getuid()) || entry.size > maximumBytes) {
      throw new Error('LOCAL_ORY_ARTIFACT_FILE_INVALID');
    }
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}
