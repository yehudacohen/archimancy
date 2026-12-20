import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type ApplicationCredentialStoreRuntime,
  type ApplicationCredentialStoreWriter,
  ApplicationCredentialUnavailableError,
  assertApplicationCredentialReference,
} from '@archimancy/archimancy';

/**
 * The satellite's credential handle: the framework `CredentialStore` runtime
 * read side (G8). It holds the install key, the install certificate and the
 * context-digest secret. Writes come only from enrollment and the local CLI.
 */
export type SatelliteCredentialStore = ApplicationCredentialStoreRuntime;

/**
 * The context-digest secret, generated at enrollment and kept for the life of
 * the install (design 3.6.1). Losing it changes the envelope ids of
 * re-executed operations, so backups include it.
 */
export const satelliteContextDigestSecretReference = 'archimancy.satellite/context-digest-secret';

/**
 * The OS keychain: macOS Keychain, Windows Credential Manager, or the Linux
 * Secret Service (`@napi-rs/keyring`). Each reference is an account under one
 * service name per install. On Linux the store is pinned: the keyring's
 * fallback (kernel keyutils) lives in memory and is lost on reboot, so a
 * headless Linux install uses `createFileCredentialStore` over a
 * `systemd-creds` or mounted directory instead.
 */
export async function createKeychainCredentialStore(options: { readonly service: string }): Promise<ApplicationCredentialStoreWriter> {
  if (!options.service.trim()) throw new Error('A keychain credential store needs a service name.');
  // static-import-exception: the native keychain binding loads only on installs that use the OS keychain.
  const { AsyncEntry } = await import('@napi-rs/keyring');
  const entry = (reference: string) => {
    assertApplicationCredentialReference(reference);
    return new AsyncEntry(options.service, reference, { linux: { store: 'secret-service' } });
  };
  const read = async (reference: string) => {
    try {
      return await entry(reference).getPassword();
    } catch (cause) {
      throw new ApplicationCredentialUnavailableError(reference, { cause: redacted(cause) });
    }
  };
  return Object.freeze({
    async has(reference: string) { return (await read(reference)) !== null; },
    async resolve(reference: string) {
      const value = await read(reference);
      if (value === null) throw new ApplicationCredentialUnavailableError(reference);
      return value;
    },
    async set(reference: string, value: string) {
      const target = entry(reference);
      try {
        await target.setPassword(value);
      } catch (cause) {
        throw new Error(`The keychain refused to store ${reference}.`, { cause: redacted(cause) });
      }
    },
    async delete(reference: string) { return entry(reference).deletePassword(); },
  });
}

/**
 * One file per reference in a directory only the install's user can read
 * (0700, files 0600, written atomically). For headless installs: point it at
 * a `systemd-creds` credentials directory (`$CREDENTIALS_DIRECTORY`, read-only,
 * decrypted by systemd, optionally TPM-sealed) or a mounted secret directory.
 * File names are the base64url of the reference.
 */
export function createFileCredentialStore(options: { readonly directory: string; readonly readOnly?: boolean }): ApplicationCredentialStoreWriter {
  const path = (reference: string) => {
    assertApplicationCredentialReference(reference);
    return join(options.directory, Buffer.from(reference, 'utf8').toString('base64url'));
  };
  const writable = () => {
    if (options.readOnly) throw new Error('This credential store is read-only; its values are provisioned outside the satellite.');
  };
  return Object.freeze({
    async has(reference: string) {
      try {
        return (await stat(path(reference))).isFile();
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
    },
    async resolve(reference: string) {
      try {
        return await readFile(path(reference), 'utf8');
      } catch (error) {
        if (isMissing(error)) throw new ApplicationCredentialUnavailableError(reference);
        throw error;
      }
    },
    async set(reference: string, value: string) {
      writable();
      const target = path(reference);
      await mkdir(options.directory, { recursive: true, mode: 0o700 });
      await chmod(options.directory, 0o700);
      const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(temporary, value, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await rename(temporary, target);
    },
    async delete(reference: string) {
      writable();
      const target = path(reference);
      try {
        await stat(target);
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
      await rm(target);
      return true;
    },
  });
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/** Native errors may echo what they were given; keep only their kind. */
function redacted(cause: unknown): Error {
  return new Error(cause instanceof Error ? cause.name : 'keychain error');
}
