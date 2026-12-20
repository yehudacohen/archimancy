// A CredentialStore provider that keeps values in one JSON file. The support inbox uses it to hold each
// team's mail-server password by reference, so the password never appears in configuration.
import { readFileSync, writeFileSync } from 'node:fs';
import {
  ApplicationCredentialReferenceError,
  type ApplicationCredentialStoreWriter,
  ApplicationCredentialUnavailableError,
} from '@archimancy/archimancy';
import type { ApplicationProviderInterfaceContract } from '@archimancy/core';

const validReference = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/u;

export interface FileCredentialStore extends ApplicationCredentialStoreWriter {
  readonly kind: 'file-credential-store';
  readonly path: string;
}

export function fileCredentialStore(path: string): FileCredentialStore {
  const read = (): Record<string, string> => {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>;
    } catch {
      return {};
    }
  };
  const write = (values: Record<string, string>) => writeFileSync(path, JSON.stringify(values), { mode: 0o600 });
  return {
    kind: 'file-credential-store',
    path,
    async set(reference, value) {
      // Name only the reference in errors, never the value.
      if (!validReference.test(reference) || reference.includes('..')) throw new ApplicationCredentialReferenceError(reference);
      write({ ...read(), [reference]: value });
    },
    async has(reference) {
      return Object.hasOwn(read(), reference);
    },
    async resolve(reference) {
      const values = read();
      if (!Object.hasOwn(values, reference)) throw new ApplicationCredentialUnavailableError(reference);
      return values[reference] as string;
    },
    async delete(reference) {
      const values = read();
      if (!Object.hasOwn(values, reference)) return false;
      delete values[reference];
      write(values);
      return true;
    },
  };
}

// What the provider tells Archimancy about itself: the capability it implements and what it guarantees.
export function registerFileCredentialStore(store: FileCredentialStore): ApplicationProviderInterfaceContract {
  return {
    apiVersion: 'archimancy.provider/v1alpha1',
    interface: 'CredentialStore',
    version: 'v1alpha1',
    requirements: [],
    guarantees: ['credentialReferences'],
    implementation: { name: store.kind },
    surface: 'experimentalSurface',
    support: 'implemented',
    diagnostics: [],
  };
}
