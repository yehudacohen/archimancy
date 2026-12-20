import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { OryKratosIdentityAdapter } from '../packages/identity-ory/src/index';
import { createIdentityStartOrySession } from './identity-start-ory-session';

// Owned, opt-in local provider qualification. No production credentials or cluster.
const receiptPath = process.argv[2];
const retainPath = process.argv[3] === '--retain' ? process.argv[4] : undefined;
if (!receiptPath || (process.argv.length > 3 && (!retainPath || !isAbsolute(retainPath) || process.argv.length !== 5))) {
  throw new Error('Usage: bun --no-env-file scripts/qualify-local-ory-identity.ts <receipt.json> [--retain /absolute/private-handoff.json]');
}
if (retainPath && resolve(receiptPath) === retainPath) throw new Error('Private handoff and public receipt must be different files.');
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const image = JSON.parse(docker('image', 'inspect', 'oryd/kratos:v26.2.0'))[0];
const imageRef = image.RepoDigests.find((value: string) => value.startsWith('oryd/kratos@sha256:'));
assert(imageRef, 'Pinned local Ory image digest is required');
const root = await mkdtemp(join(tmpdir(), 'archimancy-ory-local-'));
const owner = `archimancy-ory-${randomUUID()}`;
const volume = `${owner}-data`;
let publicPort = await availablePort();
let adminPort = await availablePort();
let publicUrl = `http://127.0.0.1:${publicPort}/`;
let adminUrl = `http://127.0.0.1:${adminPort}/`;
let container: string | undefined;
let volumeCreated = false;
let retained = false;
let handoffWritten = false;
try {
  const schema = { $id: 'https://schemas.archimancy.test/identity', $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: { traits: { type: 'object', properties: { email: { type: 'string', format: 'email', 'ory.sh/kratos': { credentials: { password: { identifier: true } } } } }, required: ['email'], additionalProperties: false } } };
  const configuration = {
    dsn: 'sqlite:///var/lib/kratos/identity.sqlite?_fk=true',
    serve: { public: { base_url: publicUrl }, admin: { base_url: adminUrl } },
    selfservice: { default_browser_return_url: publicUrl, allowed_return_urls: [publicUrl], methods: { password: { enabled: true } }, flows: { login: { ui_url: `${publicUrl}login` }, error: { ui_url: `${publicUrl}error` }, registration: { ui_url: `${publicUrl}registration` }, settings: { ui_url: `${publicUrl}settings` } } },
    identity: { default_schema_id: 'default', schemas: [{ id: 'default', url: 'file:///etc/config/identity.schema.json' }] },
    secrets: { cookie: [randomBytes(32).toString('hex')], cipher: [randomBytes(16).toString('hex')] },
    session: { lifespan: '24h' },
    courier: { smtp: { connection_uri: 'smtp://127.0.0.1:1025/' } },
    log: { level: 'error', format: 'json', leak_sensitive_values: false },
  };
  await writeFile(join(root, 'identity.schema.json'), JSON.stringify(schema), { mode: 0o600 });
  await writeFile(join(root, 'kratos.json'), JSON.stringify(configuration), { mode: 0o600 });
  docker('volume', 'create', '--label', `archimancy.qualification=${owner}`, volume); volumeCreated = true;
  const mounts = ['--user', '0:0', '-v', `${root}:/etc/config:ro`, '-v', `${volume}:/var/lib/kratos`];
  docker('run', '--rm', '--network', 'none', ...mounts, imageRef, 'migrate', 'sql', '-c', '/etc/config/kratos.json', '-e', '--yes');
  // Allocate close to binding, after the slower migration; retain the container
  // identity before start so even a failed bind is safely cleaned up.
  publicPort = await availablePort();
  do { adminPort = await availablePort(); } while (adminPort === publicPort);
  publicUrl = `http://127.0.0.1:${publicPort}/`; adminUrl = `http://127.0.0.1:${adminPort}/`;
  configuration.serve.public.base_url = publicUrl; configuration.serve.admin.base_url = adminUrl;
  configuration.selfservice.default_browser_return_url = publicUrl;
  configuration.selfservice.allowed_return_urls = [publicUrl];
  for (const [kind, flow] of Object.entries(configuration.selfservice.flows)) flow.ui_url = `${publicUrl}${kind}`;
  await writeFile(join(root, 'kratos.json'), JSON.stringify(configuration), { mode: 0o600 });
  container = docker('create', '--name', owner, '--label', `archimancy.qualification=${owner}`, '-p', `127.0.0.1:${publicPort}:4433`, '-p', `127.0.0.1:${adminPort}:4434`, ...mounts, imageRef, 'serve', '-c', '/etc/config/kratos.json', '--dev');
  docker('start', container);
  await ready(adminUrl);
  const first = await createIdentityStartOrySession({ publicUrl, adminUrl, roles: ['authenticated'] });
  const second = await createIdentityStartOrySession({ publicUrl, adminUrl, roles: ['authenticated'] });
  const adapter = new OryKratosIdentityAdapter({ publicUrl, adminUrl, issuer: publicUrl });
  const context = { application: 'local-identity-qualification', audience: ['local-identity-qualification'], catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1', trustedContextDigest: createHash('sha256').update('{}').digest('hex') };
  const request = (cookie?: string) => new Request(`${publicUrl}protected`, { headers: cookie ? { cookie } : {} });
  const a = await adapter.authenticate(request(first.cookie), context);
  const b = await adapter.authenticate(request(second.cookie), context);
  if (!a || !b) throw new Error('Expected authenticated Ory principals.');
  assert.notEqual(a.id, b.id); assert.equal(a.identity.subject, first.identityId); assert.equal(b.identity.subject, second.identityId);
  assert.equal(await adapter.authenticate(request(), context), undefined);
  assert.equal(await adapter.authenticate(request('ory_kratos_session=forged'), context), undefined);
  docker('restart', container); await ready(adminUrl);
  const restored = await adapter.authenticate(request(second.cookie), context);
  if (!restored) throw new Error('Expected restored authenticated Ory principal.');
  assert.equal(restored.id, b.id);
  if (!a.sessionId) throw new Error('Expected authenticated Ory session ID.');
  await adapter.revokeSession(a.sessionId, 'owned local qualification');
  assert.equal(await adapter.authenticate(request(first.cookie), context), undefined);
  const unrelated = await adapter.authenticate(request(second.cookie), context);
  if (!unrelated) throw new Error('Expected unrelated authenticated Ory principal.');
  assert.equal(unrelated.id, b.id);
  if (retainPath) {
    const sessions = [];
    for (const roles of [['authenticated', 'publisher'], ['authenticated', 'publisher'], ['authenticated']]) {
      const session = await createIdentityStartOrySession({ publicUrl, adminUrl, roles });
      const principal = await adapter.authenticate(request(session.cookie), context);
      if (!principal) throw new Error('Expected authenticated Ory principal.');
      assert.deepEqual([...(principal.roles ?? [])].sort(), [...roles].sort());
      sessions.push({ headers: { cookie: session.cookie }, identity: principal.identity, roles });
    }
    assert.equal(new Set(sessions.map(session => session.identity.subject)).size, 3);
    // Exclusive creation prevents overwriting another run's handoff. This file
    // contains live credentials and must never become a public test receipt.
    await writeFile(retainPath, JSON.stringify({ publicUrl, adminUrl, issuer: publicUrl, image: imageRef, container, volume, configurationDirectory: root, owner, sessions }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    handoffWritten = true;
  }
  await writeFile(receiptPath, JSON.stringify({ image: imageRef, provider: 'ory-kratos', qualification: 'real browser password flow and maintained adapter; not application RLS or browser UX acceptance', retainedProvider: Boolean(retainPath), checks: { distinctPrincipals: true, verifiedIdentitySubjects: true, anonymousDenied: true, forgedCookieDenied: true, retainedSessionAfterRestart: true, revokedSessionDenied: true, unrelatedSessionPreserved: true, ...(retainPath ? { twoPublishersAndAuthenticatedNonpublisher: true } : {}) } }, null, 2) + '\n');
  retained = Boolean(retainPath);
  console.log('Local Ory session, restart and revocation qualification passed. Receipt contains no credentials.');
} finally {
  if (!retained) {
    if (container) docker('rm', '-f', container);
    if (volumeCreated) docker('volume', 'rm', volume);
    await rm(root, { recursive: true, force: true });
    if (handoffWritten && retainPath) await rm(retainPath);
  }
}
async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); assert(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}
async function ready(base: string): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try { if ((await fetch(new URL('health/ready', base), { signal: AbortSignal.timeout(1000) })).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Owned Ory provider did not become ready');
}
