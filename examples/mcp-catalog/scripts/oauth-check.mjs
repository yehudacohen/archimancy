// Drives the signed-in MCP journey on the running Local example, headlessly:
// discovery from a 401, dynamic registration at Hydra, a real Kratos browser
// login, consent to one scope, scoped tool calls, an idempotent retry, a token
// for another audience, revocation, a second person's isolation, and call
// approval (approve then retry runs once; deny, another person and expiry are refused).
// Usage: KRATOS_PUBLIC_URL=... HYDRA_ADMIN_URL=... IDENTITY_ROUTES_URL=... \
//   node scripts/oauth-check.mjs http://127.0.0.1:<port>/__archimancy/mcp/catalog <kratos-admin-url>
// Test users come from seed/local-test-users.json (Local-only accounts).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const mcpUrl = new URL(process.argv[2] ?? '');
const kratosAdmin = new URL(process.argv[3] ?? '');
const { users } = JSON.parse(await readFile(new URL('../seed/local-test-users.json', import.meta.url), 'utf8'));
const redirectUri = 'http://127.0.0.1:1/callback';
const log = (step, detail) => console.log(`${step}:`, typeof detail === 'string' ? detail : JSON.stringify(detail));

class Jar {
  #cookies = new Map();
  store(response) {
    for (const value of response.headers.getSetCookie?.() ?? []) {
      const pair = value.split(';', 1)[0];
      const index = pair.indexOf('=');
      if (index > 0) this.#cookies.set(pair.slice(0, index), pair);
    }
  }
  header() { return [...this.#cookies.values()].join('; '); }
}

async function rpc(method, params, token, extraMeta = {}, endpoint = mcpUrl) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28', 'mcp-method': method,
      ...(params.name ? { 'mcp-name': params.name } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': { name: 'oauth-check', version: '1.0.0' },
      'io.modelcontextprotocol/clientCapabilities': {}, ...extraMeta,
    } } }),
  });
  const text = await response.text();
  return { status: response.status, challenge: response.headers.get('www-authenticate'), body: text ? JSON.parse(text) : undefined };
}

async function ensureUser(user) {
  const response = await fetch(new URL('admin/identities', kratosAdmin), {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ schema_id: 'default', traits: { email: user.email }, credentials: { password: { config: { password: user.password } } } }),
  });
  assert.ok(response.status === 201 || response.status === 409, `create test user (HTTP ${response.status})`);
}

async function kratosLogin(kratosPublic, user, jar) {
  const started = await fetch(new URL('self-service/login/browser', kratosPublic), { headers: { accept: 'application/json' }, redirect: 'manual' });
  jar.store(started);
  const flow = await started.json();
  const csrf = flow.ui.nodes.find((node) => node.attributes?.name === 'csrf_token')?.attributes.value;
  const submitted = await fetch(flow.ui.action, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/json', accept: 'application/json', cookie: jar.header() },
    body: JSON.stringify({ method: 'password', identifier: user.email, password: user.password, csrf_token: csrf }),
  });
  jar.store(submitted);
  assert.equal(submitted.status, 200, `Kratos browser login (HTTP ${submitted.status})`);
}

/** Follows browser redirects with the jar until the client callback; answers consent with `grant`. */
async function authorize(metadata, client, scopes, resource, jar, grant, audience) {
  const verifier = randomBytes(32).toString('base64url');
  const url = new URL(metadata.authorization_endpoint);
  for (const [key, value] of Object.entries({
    response_type: 'code', client_id: client.client_id, redirect_uri: redirectUri, scope: scopes.join(' '),
    state: randomBytes(16).toString('base64url'), resource,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    ...(audience ? { audience } : {}),
  })) url.searchParams.set(key, value);
  let next = url.toString();
  for (let hop = 0; hop < 20; hop += 1) {
    if (next.startsWith(redirectUri)) {
      const callback = new URL(next);
      assert.ok(callback.searchParams.get('code'), 'Authorization did not issue a code.');
      const token = await fetch(metadata.token_endpoint, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: callback.searchParams.get('code'), redirect_uri: redirectUri,
          client_id: client.client_id, code_verifier: verifier, resource }),
      });
      const body = await token.json();
      assert.equal(token.status, 200, 'Token exchange failed.');
      return body;
    }
    const response = await fetch(next, { redirect: 'manual', headers: { cookie: jar.header(), accept: 'text/html' } });
    jar.store(response);
    if (response.status >= 300 && response.status < 400) {
      next = new URL(response.headers.get('location'), next).toString();
      continue;
    }
    const page = await response.text();
    assert.equal(response.status, 200, 'Authorization page was unavailable.');
    const action = new URL(/<form method="post" action="([^"]+)"/u.exec(page)[1].replaceAll('&amp;', '&'), next);
    const form = new URLSearchParams([
      ['consent_challenge', /name="consent_challenge" value="([^"]+)"/u.exec(page)[1]],
      ['csrf_token', /name="csrf_token" value="([^"]+)"/u.exec(page)[1]],
      ['decision', 'allow'], ...grant.map((scope) => ['scope', scope]),
    ]);
    const posted = await fetch(action, { method: 'POST', redirect: 'manual', body: form,
      headers: { cookie: jar.header(), origin: action.origin, 'content-type': 'application/x-www-form-urlencoded' } });
    jar.store(posted);
    assert.equal(posted.status, 303, `consent submission answered ${posted.status}`);
    next = new URL(posted.headers.get('location'), action).toString();
  }
  throw new Error('Authorization did not reach the client callback.');
}

// 1. A protected tool answers 401 with the protected-resource metadata, which names Hydra.
const first = await rpc('tools/call', { name: 'add_note', arguments: { id: 'n', body: 'x' } });
assert.equal(first.status, 401);
const resourceMetadataUrl = /resource_metadata="([^"]+)"/u.exec(first.challenge)[1];
assert.match(first.challenge, /scope="notes:write"/u);
const prm = await (await fetch(resourceMetadataUrl)).json();
assert.equal(prm.resource, mcpUrl.toString().replace(/\/$/u, ''));
const issuer = prm.authorization_servers[0];
const metadata = await (await fetch(new URL('.well-known/openid-configuration', `${issuer.replace(/\/$/u, '')}/`))).json();
log('discovery', { status: first.status, resource: prm.resource, scopes: prm.scopes_supported, issuer, registration: metadata.registration_endpoint });

// 2. Dynamic client registration (Hydra has no open-source CIMD).
const registered = await fetch(metadata.registration_endpoint, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ client_name: 'Agent One', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'notes:read notes:write' }),
});
const client = await registered.json();
assert.equal(registered.status, 201, 'Dynamic client registration failed.');
log('registration', { client: client.client_id, audience: client.audience });

// 3. Kratos browser login, then consent that grants notes:write only.
await ensureUser(users[0]);
const jar = new Jar();
const kratosPublicUrl = new URL(process.env.KRATOS_PUBLIC_URL ?? '');
await kratosLogin(kratosPublicUrl, users[0], jar);
const tokens = await authorize(metadata, client, ['notes:read', 'notes:write'], prm.resource, jar, ['notes:write']);
assert.deepEqual(tokens.scope.split(' ').sort(), ['notes:write']);
log('consent', { granted: tokens.scope });

// 4. The official client lists only what the scope covers and adds a note; a retry returns the original result.
const sdk = new Client({ name: 'oauth-check', version: '1.0.0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
await sdk.connect(new StreamableHTTPClientTransport(mcpUrl, { requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } } }));
const listed = (await sdk.listTools()).tools.map((tool) => tool.name).sort();
assert.deepEqual(listed, ['add_note', 'entries_by_topic']);
await sdk.close();
const operationId = randomUUID();
const noteId = `note-${randomUUID()}`;
const added = await rpc('tools/call', { name: 'add_note', arguments: { id: noteId, body: 'first note' } }, tokens.access_token, { 'archimancy/retry-key': operationId });
assert.equal(added.status, 200, JSON.stringify(added.body));
assert.equal(added.body.error, undefined, JSON.stringify(added.body));
assert.notEqual(added.body.result?.isError, true, JSON.stringify(added.body));
const retried = await rpc('tools/call', { name: 'add_note', arguments: { id: noteId, body: 'first note' } }, tokens.access_token, { 'archimancy/retry-key': operationId });
assert.deepEqual(retried.body.result.structuredContent, added.body.result.structuredContent);
log('write and retry', { listed, result: added.body.result.structuredContent });

// 5. A tool needing an ungranted scope asks for step-up.
const stepUp = await rpc('tools/call', { name: 'my_notes', arguments: {} }, tokens.access_token);
assert.equal(stepUp.status, 403);
assert.match(stepUp.challenge, /error="insufficient_scope"/u);
log('step-up', stepUp.challenge);

// 6. A token for another audience is refused.
const otherAudience = 'http://127.0.0.1:2/other';
const hydraAdmin = new URL(process.env.HYDRA_ADMIN_URL ?? '');
const otherClient = await (await fetch(new URL('admin/clients', hydraAdmin), {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ client_name: 'Other resource client', redirect_uris: [redirectUri], grant_types: ['authorization_code'],
    response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'notes:write', audience: [otherAudience] }),
})).json();
// Hydra's own audience parameter gives this token the other resource as its audience.
const otherTokens = await authorize(metadata, otherClient, ['notes:write'], otherAudience, jar, ['notes:write'], otherAudience);
const foreign = await rpc('tools/call', { name: 'add_note', arguments: { id: `note-${randomUUID()}`, body: 'x' } }, otherTokens.access_token, { 'archimancy/retry-key': randomUUID() });
assert.equal(foreign.status, 401);
log('other audience', foreign.status);

// 7. Revoking the client on the connected-clients page makes its next call 401.
const clientsUrl = new URL('/__archimancy/v1/identity/oauth/clients', new URL(process.env.IDENTITY_ROUTES_URL ?? ''));
const connected = await (await fetch(clientsUrl, { headers: { cookie: jar.header(), accept: 'application/json' } })).json();
assert.ok(connected.clients.some((entry) => entry.clientId === client.client_id));
const revoked = await fetch(new URL('/__archimancy/v1/identity/oauth/clients/revoke', clientsUrl), {
  method: 'POST', redirect: 'manual', headers: { cookie: jar.header(), origin: clientsUrl.origin, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ client_id: client.client_id, csrf_token: connected.csrfToken }),
});
assert.equal(revoked.status, 303);
const afterRevoke = await rpc('tools/list', {}, tokens.access_token);
assert.equal(afterRevoke.status, 401);
log('revocation', afterRevoke.status);

// 8. A second person, granted both scopes, sees only their own notes.
await ensureUser(users[1]);
const secondJar = new Jar();
await kratosLogin(kratosPublicUrl, users[1], secondJar);
const secondTokens = await authorize(metadata, client, ['notes:read', 'notes:write'], prm.resource, secondJar, ['notes:read', 'notes:write']);
const secondNotes = await rpc('tools/call', { name: 'my_notes', arguments: {} }, secondTokens.access_token);
assert.equal(secondNotes.status, 200, JSON.stringify(secondNotes.body));
const visible = secondNotes.body.result.structuredContent ?? JSON.parse(secondNotes.body.result.content[0].text);
assert.ok(!visible.some((note) => note.id === noteId), 'the second person cannot see the first person\'s note');
log('isolation', { secondPersonNotes: visible.length });

// 9. Call approval. archive_list waits for the signed-in person's approval of that exact call.
const operatorMcp = new URL(process.env.OPERATOR_MCP_URL ?? '');
const webOrigin = new URL(process.env.IDENTITY_ROUTES_URL ?? '').origin;
const operatorFingerprint = await fetch(new URL('sessions/whoami', kratosPublicUrl), {
  headers: { cookie: jar.header(), accept: 'application/json' },
});
assert.equal(operatorFingerprint.status, 200, 'Kratos could not verify the test operator.');
const { identity: { id: subject } } = await operatorFingerprint.json();
const cli = process.env.ARCHIMANCY_CLI_BIN;
execFileSync(cli ? process.execPath : 'archimancy', [
  ...(cli ? [cli] : []), 'operator', 'bootstrap', '--out-dir', process.env.OPERATOR_OUT_DIR ?? '.archimancy/deploy',
  '--issuer', kratosPublicUrl.origin, '--subject', subject, '--identity-id', 'identity:ory:' + subject,
  '--reason', 'Local protected MCP acceptance fixture',
], { stdio: 'ignore' });

const approvalsClientResponse = await fetch(new URL('admin/clients', hydraAdmin), {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    client_name: 'Agent Approvals', redirect_uris: [redirectUri], grant_types: ['authorization_code'],
    response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'lists:write',
    authorization_code_grant_access_token_lifespan: '5m',
  }),
});
assert.equal(approvalsClientResponse.status, 201, 'Short-lived test client registration failed.');
const approvalsClient = await approvalsClientResponse.json();
const listTokens = await authorize(metadata, approvalsClient, ['lists:write'], prm.resource, jar, ['lists:write']);
const operatorTokens = await authorize(metadata, approvalsClient, ['lists:write'], operatorMcp.href, jar, ['lists:write']);
const nonOperatorTokens = await authorize(metadata, approvalsClient, ['lists:write'], operatorMcp.href, secondJar, ['lists:write']);
assert.ok(operatorTokens.expires_in <= 600, 'The access token must satisfy the configured lifetime.');
const operatorTools = await rpc('tools/list', {}, operatorTokens.access_token, {}, operatorMcp);
const nonOperatorTools = await rpc('tools/list', {}, nonOperatorTokens.access_token, {}, operatorMcp);
const publicTools = await rpc('tools/list', {}, listTokens.access_token);
assert.deepEqual(operatorTools.body.result?.tools?.map(tool => tool.name), ['archive_list']);
assert.deepEqual(nonOperatorTools.body.result?.tools, []);
assert.ok(publicTools.body.result?.tools?.every(tool => tool.name !== 'archive_list'), 'The catalog excludes operator tools.');
const listCall = (name, args, retryKey, extra = {}) => rpc('tools/call', { name, arguments: args, ...extra },
  name === 'create_list' ? listTokens.access_token : operatorTokens.access_token,
  { 'archimancy/retry-key': retryKey }, name === 'create_list' ? mcpUrl : operatorMcp);
const accept = (requestState) => ({ requestState, inputResponses: { 'archimancy/approval': { action: 'accept' } } });
async function newList() {
  const id = `list-${randomUUID()}`;
  const created = await listCall('create_list', { id, title: 'Weekend' }, randomUUID());
  assert.ok(created.body.result && !created.body.result.isError, 'The fixture list could not be created.');
  return id;
}
async function pendingArchive(listId, retryKey) {
  const asked = await listCall('archive_list', { identity: listId, patch: { archived: true } }, retryKey);
  assert.equal(asked.status, 200, 'The MCP approval request failed.');
  const result = asked.body.result;
  assert.equal(result?.resultType, 'input_required', 'The tool must ask for approval.');
  const { url, mode } = result.inputRequests['archimancy/approval'].params;
  assert.equal(mode, 'url');
  assert.equal(new URL(url).origin, webOrigin, 'Approvals are served on the application host.');
  assert.match(new URL(url).pathname, /^\/approvals\/[A-Za-z0-9_-]+$/u, 'the page URL carries only the review id');
  assert.equal(new URL(url).search, '');
  return { url, requestState: result.requestState };
}
async function openPage(url, pageJar) {
  const response = await fetch(url, { headers: { cookie: pageJar.header(), accept: 'application/json' }, redirect: 'manual' });
  return { status: response.status, body: response.status === 200 ? await response.json() : await response.text() };
}
async function decidePage(url, pageJar, decision, csrfToken) {
  const response = await fetch(url, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ decision, csrf_token: csrfToken }),
    headers: { cookie: pageJar.header(), origin: new URL(url).origin, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } });
  return { status: response.status, body: response.status === 200 ? await response.json() : await response.text() };
}
const refusalOf = (response) => response.body.error?.data?.code === 'MCP_APPROVAL_REFUSED' ? response.body.error.data.reason : 'unexpected-response';

// 9a. Approve on the page, then the retry (same retry key, with requestState) runs once, as user-confirmed.
const approvedKey = randomUUID();
const approvedList = await newList();
const approvedAsk = await pendingArchive(approvedList, approvedKey);
const approvedPage = await openPage(approvedAsk.url, jar);
assert.equal(approvedPage.status, 200, 'The requester could not open the approval page.');
assert.equal(approvedPage.body.review.status, 'pending');
assert.deepEqual(approvedPage.body.review.preview.map(field => field.field), ['identity', 'patch']);
assert.equal((await openPage(approvedAsk.url, new Jar())).status, 303);
const approvedDecision = await decidePage(approvedAsk.url, jar, 'approve', approvedPage.body.csrfToken);
assert.equal(approvedDecision.status, 200, 'The requester could not approve the call.');
const ran = await listCall('archive_list', { identity: approvedList, patch: { archived: true } }, approvedKey, accept(approvedAsk.requestState));
assert.ok(ran.body.result && !ran.body.result.isError, 'The approved call failed.');
assert.equal(ran.body.result._meta?.['archimancy/approval']?.path, 'user-confirmed');
const again = await listCall('archive_list', { identity: approvedList, patch: { archived: true } }, approvedKey, accept(approvedAsk.requestState));
const againOutcome = again.body.error ? refusalOf(again) : 'replayed';
assert.ok(
  againOutcome === 'used' || (againOutcome === 'replayed'
    && JSON.stringify(again.body.result.structuredContent) === JSON.stringify(ran.body.result.structuredContent)),
  'The second retry must return the same result or refuse a consumed approval.',
);
const consumedPage = await openPage(approvedAsk.url, jar);
assert.equal(consumedPage.body.review.consumed, true);
log('approval approve-then-retry', { path: ran.body.result._meta['archimancy/approval'].path, archived: ran.body.result.structuredContent?.value?.archived, secondRetry: againOutcome });

// 9b. A denied call is refused.
const deniedList = await newList();
const deniedKey = randomUUID();
const deniedAsk = await pendingArchive(deniedList, deniedKey);
const deniedPage = await openPage(deniedAsk.url, jar);
assert.equal((await decidePage(deniedAsk.url, jar, 'deny', deniedPage.body.csrfToken)).status, 200);
const denied = await listCall('archive_list', { identity: deniedList, patch: { archived: true } }, deniedKey, accept(deniedAsk.requestState));
assert.equal(refusalOf(denied), 'denied');
log('approval deny', refusalOf(denied));

// 9c. Another signed-in person can neither open nor decide the review.
const otherList = await newList();
const otherKey = randomUUID();
const otherAsk = await pendingArchive(otherList, otherKey);
const otherPage = await openPage(otherAsk.url, secondJar);
assert.equal(otherPage.status, 403, 'A second person must be refused access to the page.');
const ownerPage = await openPage(otherAsk.url, jar);
const otherDecision = await decidePage(otherAsk.url, secondJar, 'approve', ownerPage.body.csrfToken);
assert.equal(otherDecision.status, 403, 'A second person must be refused access to the decision.');
const stillPending = await listCall('archive_list', { identity: otherList, patch: { archived: true } }, otherKey, accept(otherAsk.requestState));
assert.equal(stillPending.body.result?.resultType, 'input_required', 'The requester still needs to decide.');
log('approval other person', { page: otherPage.status, decision: otherDecision.status });

// 9d. An expired review can no longer be approved, and its retry is refused.
const expiredList = await newList();
const expiredKey = randomUUID();
const expiredAsk = await pendingArchive(expiredList, expiredKey);
const expiringPage = await openPage(expiredAsk.url, jar);
await new Promise((resolve) => setTimeout(resolve, 62_000));
assert.equal((await openPage(expiredAsk.url, jar)).body.review.status, 'expired');
const late = await decidePage(expiredAsk.url, jar, 'approve', expiringPage.body.csrfToken);
assert.equal(late.status, 410, 'The expired approval must refuse a decision.');
const expired = await listCall('archive_list', { identity: expiredList, patch: { archived: true } }, expiredKey, accept(expiredAsk.requestState));
assert.equal(refusalOf(expired), 'expired');
log('approval expired', { decision: late.status, retry: refusalOf(expired) });

// 10. Anonymous tool calls share a budget (60 per minute per peer); past it the server answers 429 with Retry-After.
let limited;
for (let call = 0; call < 70 && !limited; call += 1) {
  const response = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2026-07-28',
      'mcp-method': 'tools/call', 'mcp-name': 'entries_by_topic' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'entries_by_topic', arguments: { topic: 'cards' }, _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'oauth-check', version: '1.0.0' },
      'io.modelcontextprotocol/clientCapabilities': {} } } }),
  });
  if (response.status === 429) limited = { call, retryAfter: response.headers.get('retry-after'), code: (await response.json()).error?.data?.code };
  else assert.equal(response.status, 200);
}
assert.ok(limited, 'anonymous calls past the budget are limited');
assert.equal(limited.code, 'MCP_RATE_LIMITED');
assert.ok(Number(limited.retryAfter) >= 1);
log('anonymous rate limit', limited);
console.log('OAuth MCP acceptance passed.');
