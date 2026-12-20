import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type { ApplicationObjectStorageRuntime } from '@archimancy/archimancy';
import type { ProcessActorIdentity, ProcessSecretSource } from '@archimancy/runtime/process-actor-runtime';
import { type as schema } from 'arktype';
import type { BrowserEngineDescriptor } from './contracts.js';

export const browserProfileReferenceSchema = schema({
  key: 'string', size: 'number.integer', sha256: 'string', origin: 'string', expiresAt: 'number.integer',
  kind: 'string', version: 'string', artifactDigest: 'string',
});

export type BrowserProfileCheckpointReference = typeof browserProfileReferenceSchema.infer;

export interface BrowserProfileScope {
  readonly actor: Pick<ProcessActorIdentity, 'id' | 'key'>;
  readonly origin: string;
  readonly engine: Pick<BrowserEngineDescriptor, 'kind' | 'version' | 'artifactDigest'>;
}

export interface BrowserProfileCheckpoints {
  load(scope: BrowserProfileScope, reference: BrowserProfileCheckpointReference): Promise<Uint8Array>;
  save(scope: BrowserProfileScope, state: Uint8Array, expiresAt: number): Promise<BrowserProfileCheckpointReference>;
  delete(reference: BrowserProfileCheckpointReference): Promise<void>;
}

const contentType = 'application/vnd.archimancy.browser-profile.v1+encrypted';
const maximumProfileBytes = 256 * 1024;
const nonceBytes = 12;
const tagBytes = 16;
const checkpointKey = /^browser-profiles\/v1\/[0-9a-f]{64}\/[0-9a-f-]{36}$/u;

/**
 * Encrypts authorized profile data before it reaches the selected private object
 * store. `objects` is usually the application's declared object store; its
 * runtime is resolved when a profile is saved, loaded or deleted, not here.
 */
export function encryptedBrowserProfileCheckpoints(options: {
  readonly environment: string;
  readonly key: ProcessSecretSource;
  readonly objects: Pick<ApplicationObjectStorageRuntime, 'put' | 'delete'>
    & Required<Pick<ApplicationObjectStorageRuntime, 'readVerified'>>;
}): BrowserProfileCheckpoints {
  const { environment, key, objects } = options;
  if (!environment.trim()) throw new Error('Browser profiles need an environment.');

  const associatedData = (scope: BrowserProfileScope, expiresAt: number, objectKey: string) => Buffer.from(JSON.stringify([
    contentType, environment, scope.actor.id, scope.actor.key, scope.origin,
    scope.engine.kind, scope.engine.version, scope.engine.artifactDigest, expiresAt, objectKey,
  ]));

  async function useKey<T>(run: (bytes: Buffer) => T): Promise<T> {
    return key.use(value => {
      if (!/^[a-zA-Z0-9_-]{43}$/u.test(value)) throw new Error('The browser profile key must encode 32 bytes.');
      const bytes = Buffer.from(value, 'base64url');
      try { return run(bytes); } finally { bytes.fill(0); }
    });
  }

  return {
    async load(scope, reference) {
      if (!checkpointKey.test(reference.key) || Date.now() >= reference.expiresAt || scope.origin !== reference.origin
        || scope.engine.kind !== reference.kind || scope.engine.version !== reference.version
        || scope.engine.artifactDigest !== reference.artifactDigest
        || reference.size <= nonceBytes + tagBytes || reference.size > maximumProfileBytes + nonceBytes + tagBytes) {
        throw new Error('The retained browser profile is expired or incompatible.');
      }
      const sealed = await objects.readVerified({ key: reference.key, size: reference.size, sha256: reference.sha256, contentType });
      if (!sealed) throw new Error('The retained browser profile is unavailable.');
      return useKey(bytes => {
        const nonce = sealed.subarray(0, nonceBytes);
        const tag = sealed.subarray(nonceBytes, nonceBytes + tagBytes);
        const ciphertext = sealed.subarray(nonceBytes + tagBytes);
        const decipher = createDecipheriv('aes-256-gcm', bytes, nonce);
        decipher.setAAD(associatedData(scope, reference.expiresAt, reference.key));
        decipher.setAuthTag(tag);
        try { return Buffer.concat([decipher.update(ciphertext), decipher.final()]); } catch {
          throw new Error('The retained browser profile failed authentication.');
        }
      });
    },
    async save(scope, state, expiresAt) {
      if (!Number.isSafeInteger(expiresAt) || Date.now() >= expiresAt || state.length < 1 || state.length > maximumProfileBytes) {
        throw new Error('The browser profile is expired or outside its size limit.');
      }
      const id = randomUUID();
      const scopeDigest = createHash('sha256').update(associatedData(scope, expiresAt, id)).digest('hex');
      const objectKey = `browser-profiles/v1/${scopeDigest}/${id}`;
      const sealed = await useKey(bytes => {
        const nonce = randomBytes(nonceBytes);
        const cipher = createCipheriv('aes-256-gcm', bytes, nonce);
        cipher.setAAD(associatedData(scope, expiresAt, objectKey));
        const ciphertext = Buffer.concat([cipher.update(state), cipher.final()]);
        return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
      });
      const sha256 = createHash('sha256').update(sealed).digest('hex');
      await objects.put({ key: objectKey, body: sealed, contentType, sha256, ifAbsent: true });
      const { kind, version, artifactDigest } = scope.engine;
      return { key: objectKey, size: sealed.length, sha256, origin: scope.origin, expiresAt, kind, version, artifactDigest };
    },
    async delete(reference) {
      if (!checkpointKey.test(reference.key)) throw new Error('The retained browser profile reference is invalid.');
      await objects.delete(reference.key);
    },
  };
}
