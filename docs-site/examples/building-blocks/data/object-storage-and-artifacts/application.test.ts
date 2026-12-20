import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { application } from './application.js';

it('declares an immutable, server-credentialed attachment store', () => {
  const graph = applicationGraphFor(application.composition);
  expect(graph?.nodes.find((node) => node.id === 'objectStore.attachments')).toMatchObject({
    kind: 'objectStore',
    objectMode: 'immutable',
    integrity: 'sha256',
    credentials: 'server-only',
    deletion: 'explicit',
    retention: { expireAfterDays: 365 },
    browserAccess: { upload: 'signed', download: 'signed', downloadAccess: 'authenticated', ttlSeconds: 300 },
  });
});
