import { createHash } from 'node:crypto';
import { app, installApplicationObjectStorageRuntimeResolver, ObjectStorage } from '@archimancy/archimancy';
import { afterEach, describe, expect, it } from 'vitest';
import { encryptedBrowserProfileCheckpoints } from '../src/index.js';

const disposers: Array<() => void> = [];
afterEach(() => { while (disposers.length > 0) disposers.pop()?.(); });

describe('encrypted browser profile checkpoints', () => {
  it('take a declared object store and resolve its runtime only when a profile is saved or loaded', async () => {
    const application = app('profile-checkpoint-store');
    application.provide(ObjectStorage, ObjectStorage.configMap());
    const profiles = application.objectStore('browser-profiles', {
      mode: 'immutable',
      maxObjectBytes: 300_000,
      contentTypes: ['application/vnd.archimancy.browser-profile.v1+encrypted'],
    });
    // Declared at module load, before any execution context provides a storage runtime.
    const checkpoints = encryptedBrowserProfileCheckpoints({
      environment: 'test-environment',
      key: { use: async (run) => run(Buffer.alloc(32, 7).toString('base64url')) },
      objects: profiles,
    });

    const data = new Map<string, Uint8Array>();
    const digest = (body: Uint8Array) => createHash('sha256').update(body).digest('hex');
    disposers.push(installApplicationObjectStorageRuntimeResolver((binding) => binding.name !== 'browser-profiles' ? undefined : {
      async put(request) {
        const body = typeof request.body === 'string' ? new TextEncoder().encode(request.body) : request.body;
        data.set(request.key, body);
        return { store: binding.name, key: request.key, size: body.byteLength, contentType: request.contentType, sha256: digest(body) };
      },
      async get(key) { return data.get(key); },
      async readVerified(expected) {
        const body = data.get(expected.key);
        return body && body.byteLength === expected.size && digest(body) === expected.sha256 ? body : undefined;
      },
      async head() { return undefined; },
      async delete(key) { data.delete(key); },
      async signUpload() { throw new Error('unused'); },
      async signDownload() { throw new Error('unused'); },
    }));

    const scope = {
      actor: { id: 'browser.v1', key: 'ticket-1' },
      origin: 'https://shop.example.test',
      engine: { kind: 'chromium', version: '149', artifactDigest: `sha256:${'a'.repeat(64)}` as const },
    };
    const state = new TextEncoder().encode('{"cookies":[]}');
    const reference = await checkpoints.save(scope, state, Date.now() + 60_000);
    expect(data.size).toBe(1);
    expect(new TextDecoder().decode(await checkpoints.load(scope, reference))).toBe('{"cookies":[]}');
    await checkpoints.delete(reference);
    expect(data.size).toBe(0);
  });
});
