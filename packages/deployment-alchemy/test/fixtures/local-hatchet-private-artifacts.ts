import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationLocalHatchetArtifactInput } from '../../src/local-hatchet-artifacts.js';

export async function withLocalHatchetArtifactFixture(run: (input: ApplicationLocalHatchetArtifactInput) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-hatchet-private-')));
  try {
    await run({ directory: join(root, 'engine'), databaseHost: 'engine-database', databaseName: 'hatchet', databaseUser: 'hatchet',
      tenantId: '707d0855-80ab-4e1f-a156-f1c4546cbf52', apiOrigin: 'http://127.0.0.1:38888', grpcHostPort: '127.0.0.1:37070',
      tokenLifetimeSeconds: 3600, databasePool: { max: 2, queueMax: 2, ddlMax: 1 } });
  } finally { await rm(root, { recursive: true, force: true }); }
}

/** Only synthetic artifact bytes. This does not qualify JWT cryptography/readiness. */
export async function completeSyntheticLocalHatchetBootstrap(input: ApplicationLocalHatchetArtifactInput) {
  const serverFile = join(input.directory, 'server.yaml');
  const server = JSON.parse(await readFile(serverFile, 'utf8'));
  server.auth.cookie.secrets = 'fixture-cookie-hash fixture-cookie-block';
  server.encryption.masterKeyset = 'fixture-master-keyset';
  server.encryption.jwt = { privateJWTKeyset: 'fixture-private-keyset', publicJWTKeyset: 'fixture-public-keyset' };
  await writeFile(serverFile, JSON.stringify(server));
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3590 })).toString('base64url');
  const token = `${Buffer.from('{}').toString('base64url')}.${payload}.fixture`;
  await writeFile(join(input.directory, 'worker-token'), token);
  await writeFile(join(input.directory, 'bootstrap-state'), 'complete\n');
  return token;
}

