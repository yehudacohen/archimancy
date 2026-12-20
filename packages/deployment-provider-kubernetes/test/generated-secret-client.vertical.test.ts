// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import type { CoreV1Api } from '@kubernetes/client-node';
import { expect, it } from 'vitest';
import { readGeneratedSecret } from '../src/generated-secret-client.js';

it('treats a missing namespace as an absent generated Secret during a fresh plan', async () => {
  const missingNamespace = new Error('HTTP-Code: 404\nMessage: Unsuccessful HTTP Request');
  const core = {
    readNamespacedSecret: async () => { throw missingNamespace; },
  } as unknown as CoreV1Api;
  await expect(readGeneratedSecret(core, 'new-system', 'private-key')).resolves.toBeUndefined();
});

it('preserves non-404 Kubernetes read errors', async () => {
  const failure = new Error('HTTP-Code: 403\nMessage: Forbidden');
  const core = {
    readNamespacedSecret: async () => { throw failure; },
  } as unknown as CoreV1Api;
  await expect(readGeneratedSecret(core, 'new-system', 'private-key')).rejects.toBe(failure);
});
