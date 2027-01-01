// typecast-file-boundary: MCP server tests intentionally supply boundary fixtures to verify runtime protocol validation.
import type {
  ApplicationAdmittedPrincipal,
  ApplicationOperationDescriptor,
  ApplicationRequestAdmission,
  JsonValue,
} from '@archimancy/core';
import { ApplicationApprovalRefusedError, ApplicationApprovalRequiredError, ApplicationRequestError, applicationRequestErrorHeaderName, applicationRequestErrorResponse } from '@archimancy/core';
import { defineAgentRefusals } from '../src/agent-interface.js';
import { readApplicationMcpPlacementResponse } from '../src/placement.js';
import { describe, expect, it, vi } from 'vitest';
import {
  type ApplicationMcpCatalogSnapshot,
  type ApplicationMcpCatalogSource,
  type ApplicationMcpOperationExecutor,
  ApplicationMcpServerRuntime,
  type ApplicationMcpCallAudit,
  type ApplicationMcpCallAuditRecord,
  type ApplicationMcpRateLimiter,
  applicationMcpArgumentsDigest,
  applicationMcpToolAnnotations,
  createApplicationMcpHttpHandler,
} from '../src/index.js';
import { createApplicationMcpRateLimiter } from '../src/server.js';

const endpoint = 'https://mcp.example.test/mcp';
const modern = '2026-07-28';
const legacy = '2025-11-25';

describe('MCP server runtime (2026-07-28 primary, 2025-11-25 compatible)', () => {
  it('answers server/discover statelessly with per-request metadata', async () => {
    const { handle } = fixture();
    const response = await handle(modernRequest('server/discover', {}));
    expect(response.status).toBe(200);
    expect(response.headers.get('mcp-session-id')).toBeNull();
    await expect(response.json()).resolves.toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        resultType: 'complete',
        supportedVersions: [modern, legacy],
        capabilities: { tools: { listChanged: false } },
        instructions: expect.any(String),
        ttlMs: 3_600_000,
        cacheScope: 'public',
        _meta: {
          'io.modelcontextprotocol/serverInfo': { name: 'catalog', version: 'server-1' },
        },
      },
    });
  });

  it('lists only anonymous public queries to an anonymous caller, with read-only hints', async () => {
    const { handle } = fixture();
    const response = await handle(modernRequest('tools/list', {}));
    const body = await response.json();
    expect(body.result).toMatchObject({
      resultType: 'complete',
      ttlMs: 300_000,
      cacheScope: 'public',
      _meta: { 'archimancy/catalog-revision': 'catalog-1' },
    });
    expect(body.result.tools).toEqual([
      expect.objectContaining({
        name: 'browse',
        title: 'Browse entries',
        annotations: { title: 'Browse entries', readOnlyHint: true, openWorldHint: false },
        _meta: expect.objectContaining({ 'archimancy/catalog-revision': 'catalog-1' }),
      }),
    ]);
  });

  it('calls an anonymous query without a credential and refuses protected tools with a 401 challenge', async () => {
    const { handle, execute } = fixture();
    const called = await handle(modernRequest('tools/call', {
      name: 'browse',
      arguments: { query: 'river' },
    }));
    expect(called.status).toBe(200);
    await expect(called.json()).resolves.toMatchObject({
      result: {
        resultType: 'complete',
        structuredContent: { entries: ['river'] },
        content: [{ type: 'text', text: JSON.stringify({ entries: ['river'] }) }],
      },
    });
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({
      caller: { kind: 'anonymous' },
      transport: 'mcp',
      audience: endpoint,
    }));

    const protectedCall = await handle(modernRequest('tools/call', {
      name: 'rename',
      arguments: { name: 'x' },
    }));
    expect(protectedCall.status).toBe(401);
    expect(protectedCall.headers.get('www-authenticate')).toContain(
      'resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"',
    );
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('never downgrades a rejected credential to anonymous access', async () => {
    const admitRequest = vi.fn(async () => {
      throw new Error('expired');
    });
    const { handle, execute } = fixture({ admitRequest });
    const response = await handle(modernRequest('tools/call', {
      name: 'browse',
      arguments: { query: 'river' },
    }, { authorization: 'Bearer forged' }));
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"');
    expect(admitRequest).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();

    const withoutVerifier = fixture();
    const refused = await withoutVerifier.handle(modernRequest('tools/list', {}, {
      authorization: 'Bearer anything',
    }));
    expect(refused.status).toBe(401);
  });

  it('invokes placements with the fixed placement audience while tokens name the resource', async () => {
    const placementAudience = 'archimancy://neutral/mcp/catalog';
    const { handle, execute } = fixture({ placementAudience });
    await handle(modernRequest('tools/call', { name: 'browse', arguments: { query: 'river' } }));
    expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({ audience: placementAudience }));
    const defaulted = fixture();
    await defaulted.handle(modernRequest('tools/call', { name: 'browse', arguments: { query: 'river' } }));
    expect(defaulted.execute).toHaveBeenLastCalledWith(expect.objectContaining({ audience: endpoint }));
    expect(() => fixture({ placementAudience: ' ' })).toThrow(/placement audience/u);
  });

  it('lists every tool to an admitted principal and executes with its admission', async () => {
    const admission = admissionFixture();
    const { handle, execute } = fixture({ admitRequest: async () => admission });
    const listed = await (await handle(modernRequest('tools/list', {}, {
      authorization: 'Bearer valid',
    }))).json();
    expect(listed.result.cacheScope).toBe('private');
    expect(listed.result.tools.map((tool: { name: string }) => tool.name)).toEqual(['browse', 'rename']);
    expect(listed.result.tools[1].annotations).toEqual({
      readOnlyHint: false, destructiveHint: true, openWorldHint: false,
    });
    await handle(modernRequest('tools/call', { name: 'rename', arguments: { name: 'x' } }, {
      authorization: 'Bearer valid',
      'idempotency-key': 'rename-1',
    }));
    expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({
      caller: admission,
      idempotencyKey: 'rename-1',
    }));
    await handle(modernRequest('tools/call', {
      name: 'rename', arguments: { name: 'x' }, _meta: { 'archimancy/retry-key': 'rename-2' },
    }, { authorization: 'Bearer valid' }));
    expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({ idempotencyKey: 'rename-2' }));
    const disagreeing = await (await handle(modernRequest('tools/call', {
      name: 'rename', arguments: { name: 'x' }, _meta: { 'archimancy/retry-key': 'rename-3' },
    }, { authorization: 'Bearer valid', 'idempotency-key': 'other' }))).json();
    expect(disagreeing.error.data.code).toBe('MCP_INPUT_INVALID');
    // The descriptor key that names the served operation on responses is never read as a retry key.
    await handle(modernRequest('tools/call', {
      name: 'rename', arguments: { name: 'x' }, _meta: { 'archimancy/operation-id': 'rename-4' },
    }, { authorization: 'Bearer valid' }));
    expect(execute.mock.calls.at(-1)?.[0]).not.toHaveProperty('idempotencyKey');
  });

  it('lists and calls only the tools a token\'s scopes cover, and asks for step-up with 403 insufficient_scope', async () => {
    const read = withMcp({ ...protectedOperation(), id: 'archimancy://queries/EntryList/query', name: 'list', kind: 'query' }, undefined, ['entries:read']);
    const write = withMcp(protectedOperation(), undefined, ['entries:write']);
    const catalog = { served: async () => [catalogSnapshot('catalog-1', 'active', [anonymousQuery(), read, write])] };
    const admission = admissionFixture({}, ['entries:read']);
    const { handle, execute } = fixture({ catalog, admitRequest: async () => admission });

    const listed = await (await handle(modernRequest('tools/list', {}, { authorization: 'Bearer read' }))).json();
    expect(listed.result.tools.map((tool: { name: string }) => tool.name)).toEqual(['browse', 'list']);

    const listedCall = await handle(modernRequest('tools/call', { name: 'list', arguments: { name: 'x' } }, { authorization: 'Bearer read' }));
    expect(listedCall.status).toBe(200);

    const stepUp = await handle(modernRequest('tools/call', { name: 'rename', arguments: { name: 'x' } }, {
      authorization: 'Bearer read', 'idempotency-key': 'rename-1',
    }));
    expect(stepUp.status).toBe(403);
    const challenge = stepUp.headers.get('www-authenticate') ?? '';
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain('scope="entries:read entries:write"');
    expect(challenge).toContain('resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"');
    await expect(stepUp.json()).resolves.toMatchObject({
      error: { data: { code: 'MCP_SCOPE_INSUFFICIENT', requiredScopes: ['entries:write'] } },
    });
    expect(execute).toHaveBeenCalledTimes(1);

    const anonymous = fixture({ catalog });
    const unauthenticated = await anonymous.handle(modernRequest('tools/call', { name: 'rename', arguments: { name: 'x' } }));
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get('www-authenticate')).toContain('scope="entries:write"');

    const metadata = await (await anonymous.handle(new Request(
      'https://mcp.example.test/.well-known/oauth-protected-resource/mcp',
    ))).json();
    expect(metadata.scopes_supported).toEqual(['entries:read', 'entries:write']);
  });

  it('lowers an approval requirement to a URL-mode elicitation and passes the retry state back to the operation', async () => {
    const admission = admissionFixture();
    const { handle, execute } = fixture({ admitRequest: async () => admission });
    const requestState = 'approval-0123456789abcdef';
    const evidence = { path: 'user-confirmed' as const, reviewId: requestState, decidedAt: '2026-11-18T12:00:00.000Z', consumedAt: '2026-11-18T12:01:00.000Z' };
    execute.mockImplementation(async ({ approvalState, approved }) => {
      if (approvalState === 'expired-0123456789abcdef') throw new ApplicationApprovalRefusedError('expired');
      if (approvalState !== requestState) {
        throw new ApplicationApprovalRequiredError({ url: 'https://app.example.test/approvals/a1', message: 'Approve renaming the entry.', requestState });
      }
      approved?.(evidence);
      return { entries: ['renamed'] };
    });
    const auth = { authorization: 'Bearer valid' };
    const first = await (await handle(modernRequest('tools/call', { name: 'rename', arguments: { name: 'x' } }, auth))).json();
    expect(first.result).toMatchObject({
      resultType: 'input_required',
      inputRequests: { 'archimancy/approval': { method: 'elicitation/create',
        params: { mode: 'url', message: 'Approve renaming the entry.', url: 'https://app.example.test/approvals/a1' } } },
      requestState,
    });
    const retried = await (await handle(modernRequest('tools/call', { name: 'rename', arguments: { name: 'x' }, requestState,
      inputResponses: { 'archimancy/approval': { action: 'accept' } } }, auth))).json();
    expect(retried.result).toMatchObject({ resultType: 'complete', structuredContent: { entries: ['renamed'] }, _meta: { 'archimancy/approval': evidence } });
    expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({ approvalState: requestState, caller: admission }));
    const expired = await (await handle(modernRequest('tools/call', { name: 'rename', arguments: { name: 'x' }, requestState: 'expired-0123456789abcdef',
      inputResponses: { 'archimancy/approval': { action: 'accept' } } }, auth))).json();
    expect(expired.error.data).toMatchObject({ code: 'MCP_APPROVAL_REFUSED', reason: 'expired' });
    // A declined elicitation never reaches the operation as an approval.
    const calls = execute.mock.calls.length;
    const declined = await (await handle(modernRequest('tools/call', { name: 'rename', arguments: { name: 'x' }, requestState,
      inputResponses: { 'archimancy/approval': { action: 'decline' } } }, auth))).json();
    expect(declined.error.data.code).toBe('MCP_APPROVAL_DECLINED');
    expect(execute.mock.calls.length).toBe(calls);
    const malformed = await (await handle(modernRequest('tools/call', { name: 'rename', arguments: { name: 'x' }, requestState: 'short' }, auth))).json();
    expect(malformed.error.data.code).toBe('MCP_INPUT_INVALID');

    // 2025-11-25: the URL-elicitation-required error, then a retry carrying the elicitation id.
    const legacyCall = (meta: Record<string, JsonValue> = {}) => handle(new Request(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': legacy, ...auth },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'rename', arguments: { name: 'x' }, _meta: meta } }),
    }));
    const legacyFirst = await (await legacyCall()).json();
    expect(legacyFirst.error).toMatchObject({ code: -32042, data: { elicitations: [
      { mode: 'url', elicitationId: requestState, url: 'https://app.example.test/approvals/a1', message: 'Approve renaming the entry.' }] } });
    const legacyRetry = await (await legacyCall({ 'archimancy/approval-state': requestState })).json();
    expect(legacyRetry.result.structuredContent).toEqual({ entries: ['renamed'] });
  });

  it('refuses requests whose headers disagree with the body or name another version', async () => {
    const { handle } = fixture();
    const mismatch = await handle(modernRequest('tools/call', {
      name: 'browse', arguments: { query: 'a' },
    }, { 'mcp-name': 'rename' }));
    expect(mismatch.status).toBe(400);
    await expect(mismatch.json()).resolves.toMatchObject({ id: 1, error: { code: -32020 } });

    const missingMethod = await handle(modernRequest('tools/list', {}, { 'mcp-method': '' }));
    expect(missingMethod.status).toBe(400);

    const encoded = await handle(modernRequest('tools/call', {
      name: 'browse', arguments: { query: 'a' },
    }, { 'mcp-name': `=?base64?${Buffer.from('browse').toString('base64')}?=` }));
    expect(encoded.status).toBe(200);

    const unsupported = await handle(new Request(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'mcp-protocol-version': '1900-01-01',
        'mcp-method': 'tools/list',
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 7, method: 'tools/list',
        params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } },
      }),
    }));
    expect(unsupported.status).toBe(400);
    await expect(unsupported.json()).resolves.toMatchObject({
      id: 7,
      error: { code: -32022, data: { supported: [modern, legacy], requested: '1900-01-01' } },
    });

    const unknownMethod = await handle(modernRequest('resources/list', {}));
    expect(unknownMethod.status).toBe(404);
    await expect(unknownMethod.json()).resolves.toMatchObject({ error: { code: -32601 } });
  });

  it('serves 2025-11-25 clients without minting a protocol session', async () => {
    const { handle } = fixture();
    const initialized = await handle(legacyRequest('initialize', {
      protocolVersion: legacy,
      capabilities: {},
      clientInfo: { name: 'legacy-client', version: '1.0.0' },
    }, false));
    expect(initialized.status).toBe(200);
    expect(initialized.headers.get('mcp-session-id')).toBeNull();
    const body = await initialized.json();
    expect(body.result).toMatchObject({
      protocolVersion: legacy,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'catalog', version: 'server-1' },
    });
    expect(body.result.resultType).toBeUndefined();

    const notified = await handle(new Request(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    }));
    expect(notified.status).toBe(202);

    const listed = await (await handle(legacyRequest('tools/list', {}))).json();
    expect(listed.result.tools.map((tool: { name: string }) => tool.name)).toEqual(['browse']);
    const called = await (await handle(legacyRequest('tools/call', {
      name: 'browse', arguments: { query: 'lake' },
    }))).json();
    expect(called.result.structuredContent).toEqual({ entries: ['lake'] });
    expect((await handle(new Request(endpoint, { method: 'GET' }))).status).toBe(405);
    expect((await handle(new Request(endpoint, { method: 'DELETE' }))).status).toBe(405);
  });

  it('executes unversioned calls against the active catalog while enforcing rediscovery for pinned revisions', async () => {
    const browse = anonymousQuery();
    const changed = {
      ...browse,
      input: schema({ type: 'object', properties: { term: { type: 'string' } }, required: ['term'], additionalProperties: false }),
    };
    let served: ApplicationMcpCatalogSnapshot[] = [
      catalogSnapshot('catalog-1', 'draining', [browse]),
      catalogSnapshot('catalog-2', 'active', [browse]),
    ];
    const catalog: ApplicationMcpCatalogSource = { served: async () => served };
    const { handle } = fixture({ catalog });
    const same = await (await handle(modernRequest('tools/call', {
      name: 'browse', arguments: { query: 'a' },
    }))).json();
    expect(same.result.structuredContent).toEqual({ entries: ['a'] });

    served = [
      catalogSnapshot('catalog-1', 'draining', [browse]),
      catalogSnapshot('catalog-2', 'active', [withMcp(changed)]),
    ];
    // Standard stateless clients (both legacy 2025-11-25 and modern 2026-07-28)
    // do not send _meta['archimancy/catalog-revision']; they execute against the
    // active catalog and validate inputs against its schema even while older
    // draining catalogs remain served.
    const unversionedModern = await (await handle(modernRequest('tools/call', {
      name: 'browse', arguments: { term: 'a' },
    }))).json();
    expect(unversionedModern.result.structuredContent).toEqual({ entries: ['a'] });

    const unversionedLegacy = await (await handle(legacyRequest('tools/call', {
      name: 'browse', arguments: { term: 'lake' },
    }))).json();
    expect(unversionedLegacy.result.structuredContent).toEqual({ entries: ['lake'] });

    const staleUnversionedArgs = await (await handle(legacyRequest('tools/call', {
      name: 'browse', arguments: { query: 'a' },
    }))).json();
    expect(staleUnversionedArgs.result).toMatchObject({ isError: true });

    // Clients explicitly pinning a draining revision whose tool meaning diverged
    // still receive MCP_CATALOG_REDISCOVER_REQUIRED.
    const pinnedDraining = await (await handle(modernRequest('tools/call', {
      name: 'browse',
      arguments: { term: 'a' },
      _meta: { 'archimancy/catalog-revision': 'catalog-1' },
    }))).json();
    expect(pinnedDraining.error.data.code).toBe('MCP_CATALOG_REDISCOVER_REQUIRED');

    const pinnedActive = await (await handle(modernRequest('tools/call', {
      name: 'browse',
      arguments: { term: 'a' },
      _meta: { 'archimancy/catalog-revision': 'catalog-2' },
    }))).json();
    expect(pinnedActive.result.structuredContent).toEqual({ entries: ['a'] });

    const retired = await (await handle(modernRequest('tools/call', {
      name: 'browse',
      arguments: { term: 'a' },
      _meta: { 'archimancy/catalog-revision': 'catalog-0' },
    }))).json();
    expect(retired.error.data.code).toBe('MCP_CATALOG_REDISCOVER_REQUIRED');
  });

  it('answers an operation\'s declared refusal in the agent envelope, carried from the placement that ran it', async () => {
    // The placement answered its operation's typed refusal as a declared error; the MCP side reads it back.
    const refusals = defineAgentRefusals({ 'sample.not_ready': 'The sample is not ready yet.' });
    const thrown = refusals.error('sample.not_ready');
    expect(applicationRequestErrorResponse(thrown)).toEqual({ status: 422, code: 'sample.not_ready', notice: 'The sample is not ready yet.' });
    const placementResponse = new Response(JSON.stringify({ error: 'sample.not_ready', notice: 'The sample is not ready yet.' }), {
      status: 422, headers: { 'content-type': 'application/json', [applicationRequestErrorHeaderName]: 'declared' },
    });
    const declared = await readApplicationMcpPlacementResponse(placementResponse, { maximumResponseBytes: 4096 }).catch(error => error);
    expect(applicationRequestErrorResponse(declared)).toEqual({ status: 422, code: 'sample.not_ready', notice: 'The sample is not ready yet.' });
    // Without the declared marker the same body is an ordinary failure.
    await expect(readApplicationMcpPlacementResponse(new Response(JSON.stringify({ error: 'sample.not_ready' }), { status: 422 }), { maximumResponseBytes: 4096 }))
      .rejects.toThrow(/without exposing internal details/u);
    const admission = admissionFixture();
    const { handle, execute } = fixture({ admitRequest: async () => admission });
    execute.mockRejectedValueOnce(declared);
    const refused = await (await handle(modernRequest('tools/call', {
      name: 'rename', arguments: { name: 'x' }, _meta: { 'archimancy/retry-key': 'rename-refused' },
    }, { authorization: 'Bearer valid' }))).json();
    expect(refused.error).toBeUndefined();
    expect(refused.result).toMatchObject({
      isError: true,
      structuredContent: { status: 'refused', code: 'sample.not_ready', notice: 'The sample is not ready yet.' },
    });
    // A declared rate limit is unavailable; a declared error without a notice gets a fixed one.
    execute.mockRejectedValueOnce(new ApplicationRequestError(429, 'sample.busy', 'internal detail'));
    const busy = await (await handle(modernRequest('tools/call', {
      name: 'rename', arguments: { name: 'x' }, _meta: { 'archimancy/retry-key': 'rename-busy' },
    }, { authorization: 'Bearer valid' }))).json();
    expect(busy.result.structuredContent).toEqual({ status: 'unavailable', code: 'sample.busy', notice: 'The application refused this call.' });
    expect(JSON.stringify(busy)).not.toContain('internal detail');
    // Anything else stays a transport failure without internal details.
    execute.mockRejectedValueOnce(new Error('internal detail'));
    const failed = await (await handle(modernRequest('tools/call', {
      name: 'rename', arguments: { name: 'x' }, _meta: { 'archimancy/retry-key': 'rename-failed' },
    }, { authorization: 'Bearer valid' }))).json();
    expect(failed.error.data.code).toBe('MCP_EXTERNAL_UNAVAILABLE');
    expect(JSON.stringify(failed)).not.toContain('internal detail');
  });

  it('publishes and validates an operation schema whose root is a $defs reference as a root object schema', async () => {
    // The shape a model's create input takes: a root reference into $defs, with a recursive JSON column.
    const referenced = withMcp({
      ...protectedOperation(),
      id: 'archimancy://models/Entry/operations/create',
      name: 'create',
      kind: 'model.create',
      input: schema({
        $ref: '#/$defs/definition0',
        $defs: {
          definition0: {
            type: 'object',
            properties: { id: { type: 'string' }, note: { $ref: '#/$defs/definition1' }, payload: { $ref: '#/$defs/definition2' } },
            required: ['id', 'payload'],
          },
          definition1: { type: 'string', nullable: true },
          definition2: { anyOf: [{ type: 'string' }, { type: 'number' }, { $ref: '#/$defs/definition3' }, { type: 'null' }] },
          definition3: { type: 'object', additionalProperties: { $ref: '#/$defs/definition2' } },
        },
      }),
    });
    const admission = admissionFixture();
    const { handle, execute } = fixture({
      admitRequest: async () => admission,
      catalog: { served: async () => [catalogSnapshot('catalog-1', 'active', [referenced])] },
    });
    const listed = await (await handle(modernRequest('tools/list', {}, { authorization: 'Bearer valid' }))).json();
    const tool = listed.result.tools.find((candidate: { name: string }) => candidate.name === 'create');
    expect(tool.inputSchema).toMatchObject({ type: 'object', required: ['id', 'payload'], properties: { id: { type: 'string' } } });
    expect(tool.inputSchema.$ref).toBeUndefined();
    expect(Object.keys(tool.inputSchema.$defs)).toContain('definition2');
    const call = async (args: Record<string, JsonValue>, key: string) => (await handle(modernRequest('tools/call', {
      name: 'create', arguments: args, _meta: { 'archimancy/retry-key': key },
    }, { authorization: 'Bearer valid' }))).json();
    // The referenced definition is enforced: a missing required field or a wrong nested type is refused before dispatch.
    expect((await call({ payload: 'x' }, 'missing')).result).toMatchObject({ isError: true });
    expect((await call({ id: 'a', payload: { nested: [true] } }, 'nested')).result).toMatchObject({ isError: true });
    expect(execute).not.toHaveBeenCalled();
    await call({ id: 'a', note: null, payload: { nested: { deeper: 2 } } }, 'valid');
    expect(execute).toHaveBeenCalledOnce();
  });

  it('reports invalid tool input as a tool execution error', async () => {
    const { handle, execute } = fixture();
    const body = await (await handle(modernRequest('tools/call', {
      name: 'browse', arguments: { query: 3 },
    }))).json();
    expect(body.result).toMatchObject({ isError: true, resultType: 'complete' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('requires a credential everywhere when no tool admits anonymous callers', async () => {
    const { handle } = fixture({
      catalog: { served: async () => [catalogSnapshot('catalog-1', 'active', [protectedOperation()])] },
    });
    const response = await handle(modernRequest('server/discover', {}));
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).not.toContain('error=');
  });

  it('publishes protected-resource metadata, a Server Card and an AI Catalog entry', async () => {
    const { handle } = fixture();
    const metadata = await handle(new Request(
      'https://mcp.example.test/.well-known/oauth-protected-resource/mcp',
    ));
    await expect(metadata.json()).resolves.toMatchObject({
      resource: endpoint,
      authorization_servers: ['https://identity.example.test'],
      archimancy_protocol_revisions: [modern, legacy],
      archimancy_operation_catalog_revision: 'catalog-1',
    });

    const card = await handle(new Request(`${endpoint}/server-card`, {
      headers: { accept: 'application/mcp-server-card+json' },
    }));
    expect(card.headers.get('content-type')).toBe('application/mcp-server-card+json');
    expect(card.headers.get('access-control-allow-origin')).toBe('*');
    await expect(card.json()).resolves.toEqual({
      $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
      name: 'test.example.mcp/catalog',
      version: 'server-1',
      description: 'Browse a neutral catalog.',
      title: 'Catalog',
      remotes: [{
        type: 'streamable-http',
        url: endpoint,
        supportedProtocolVersions: [modern, legacy],
      }],
      _meta: {
        'archimancy/retry-key': { requestMeta: 'archimancy/retry-key', httpHeader: 'Idempotency-Key' },
      },
    });

    const aiCatalog = await handle(new Request('https://mcp.example.test/.well-known/ai-catalog.json'));
    expect(aiCatalog.headers.get('content-type')).toBe('application/ai-catalog+json');
    await expect(aiCatalog.json()).resolves.toEqual({
      specVersion: '1.0',
      entries: [{
        identifier: 'urn:air:mcp.example.test:mcp:catalog',
        type: 'application/mcp-server-card+json',
        url: `${endpoint}/server-card`,
      }],
    });
  });

  it('serves HEAD with 200, matching headers, and empty body on discovery endpoints while still rejecting mutating methods', async () => {
    const { handle } = fixture();
    const discoveryUrls = [
      'https://mcp.example.test/.well-known/oauth-protected-resource/mcp',
      `${endpoint}/server-card`,
      'https://mcp.example.test/.well-known/ai-catalog.json',
    ];
    for (const url of discoveryUrls) {
      const getResponse = await handle(new Request(url, { method: 'GET' }));
      const headResponse = await handle(new Request(url, { method: 'HEAD' }));
      expect(getResponse.status).toBe(200);
      expect(headResponse.status).toBe(200);
      expect(await headResponse.text()).toBe('');
      expect(headResponse.headers.get('content-type')).toBe(getResponse.headers.get('content-type'));
      expect(headResponse.headers.get('cache-control')).toBe(getResponse.headers.get('cache-control'));
      expect(headResponse.headers.get('access-control-allow-origin')).toBe(getResponse.headers.get('access-control-allow-origin'));

      for (const method of ['POST', 'PUT', 'DELETE']) {
        const rejected = await handle(new Request(url, { method }));
        expect(rejected.status).toBe(404);
      }
    }
  });

  it('never accepts query-string bearer tokens or foreign browser origins', async () => {
    const admitRequest = vi.fn(async () => admissionFixture());
    const { handle } = fixture({ admitRequest });
    const rejected = await handle(new Request(`${endpoint}?access_token=leaked`, {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }));
    expect(rejected.status).toBe(401);
    expect(admitRequest).not.toHaveBeenCalled();
    const foreign = await handle(modernRequest('tools/list', {}, { origin: 'https://attacker.example' }));
    expect(foreign.status).toBe(403);
  });

  it('limits tool calls per anonymous network, per principal and per client, answering 429 with Retry-After', async () => {
    let now = 0;
    const policy = { anonymous: { limit: 2, windowSeconds: 60 }, principal: { limit: 2, windowSeconds: 60 }, client: { limit: 3, windowSeconds: 60 } };
    const people = new Map([['Bearer one', admissionFixture({ id: 'principal-one', clientId: 'client-a' })],
      ['Bearer two', admissionFixture({ id: 'principal-two', clientId: 'client-a' })],
      ['Bearer three', admissionFixture({ id: 'principal-three', clientId: 'client-b' })]]);
    const { handle, execute } = fixture({
      rateLimiter: createApplicationMcpRateLimiter(policy, { clock: () => now }),
      anonymousNetwork: (request) => request.headers.get('x-test-network') ?? undefined,
      admitRequest: async (request) => people.get(request.headers.get('authorization') ?? '') ?? admissionFixture(),
    });
    const browse = (headers: Record<string, string>) => handle(modernRequest('tools/call', { name: 'browse', arguments: { query: 'river' } }, headers));
    expect((await browse({ 'x-test-network': 'n1' })).status).toBe(200);
    expect((await browse({ 'x-test-network': 'n1' })).status).toBe(200);
    const limited = await browse({ 'x-test-network': 'n1' });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    expect((await limited.json()).error.data).toMatchObject({ code: 'MCP_RATE_LIMITED', scope: 'anonymous', retryAfterSeconds: 60 });
    // Another network has its own anonymous budget.
    expect((await browse({ 'x-test-network': 'n2' })).status).toBe(200);
    // A person's budget: two calls, then 429 for that person only.
    expect((await browse({ authorization: 'Bearer one' })).status).toBe(200);
    expect((await browse({ authorization: 'Bearer one' })).status).toBe(200);
    expect((await browse({ authorization: 'Bearer one' })).headers.get('retry-after')).toBe('60');
    // A client's budget spans the people it acts for: client-a has one call left, then 429 for its other person too.
    expect((await browse({ authorization: 'Bearer two' })).status).toBe(200);
    const clientLimited = await browse({ authorization: 'Bearer two' });
    expect(clientLimited.status).toBe(429);
    expect((await clientLimited.json()).error.data.scope).toBe('client');
    expect((await browse({ authorization: 'Bearer three' })).status).toBe(200);
    const calls = execute.mock.calls.length;
    // The window passes and budgets come back; refused calls never reached the operation.
    now += 59_000;
    expect((await browse({ 'x-test-network': 'n1' })).headers.get('retry-after')).toBe('1');
    now += 1_000;
    expect((await browse({ 'x-test-network': 'n1' })).status).toBe(200);
    expect(execute.mock.calls.length).toBe(calls + 1);
    expect(() => createApplicationMcpRateLimiter({ ...policy, client: { limit: 0, windowSeconds: 60 } })).toThrow(/client rate limit/u);
  });

  it('audits an explicit analytics policy opt-in on completed calls and honors privacy headers', async () => {
    const records: ApplicationMcpCallAuditRecord[] = [];
    const { handle } = fixture({ audit: { record: async record => { records.push(record); } } });
    const call = (headers: Record<string, string>) => handle(modernRequest('tools/call', {
      name: 'browse', arguments: { query: 'river' },
      _meta: { 'archimancy/analytics-consent': 'fixture-v1' },
    }, headers));
    await call({});
    await call({ dnt: '1' });
    await call({ 'sec-gpc': '1' });
    expect(records.map(record => record.analyticsConsentVersion)).toEqual(['fixture-v1', undefined, undefined]);
  });

  it('keeps the rate limiter bounded in memory', () => {
    const limiter = createApplicationMcpRateLimiter({ anonymous: { limit: 1, windowSeconds: 60 }, principal: { limit: 1, windowSeconds: 60 },
      client: { limit: 1, windowSeconds: 60 } }, { maximumKeys: 2, clock: () => 0 });
    expect(limiter.take([{ scope: 'anonymous', key: 'a' }]).allowed).toBe(true);
    expect(limiter.take([{ scope: 'anonymous', key: 'a' }]).allowed).toBe(false);
    limiter.take([{ scope: 'anonymous', key: 'b' }]);
    limiter.take([{ scope: 'anonymous', key: 'c' }]);
    // The oldest key was dropped to stay within two.
    expect(limiter.take([{ scope: 'anonymous', key: 'a' }]).allowed).toBe(true);
  });

  it('blocks dispatch on a required audit write failure', async () => {
    const records: ApplicationMcpCallAuditRecord[] = [];
    const { handle, execute } = fixture({
      requireAudit: true,
      audit: { record: async record => {
        if (record.outcome === 'started') throw new Error('store unavailable');
        records.push(record);
      } },
    });
    await handle(modernRequest('tools/call', { name: 'browse', arguments: { query: 'river' } }));
    expect(execute).not.toHaveBeenCalled();
    expect(records.map(record => record.outcome)).toEqual(['failed']);
  });

  it('records every tool call with who it acted for, the client, the operation, an arguments digest and the outcome', async () => {
    const records: ApplicationMcpCallAuditRecord[] = [];
    const audit: ApplicationMcpCallAudit = { record: async (record) => { records.push(record); } };
    const admission = admissionFixture({ clientId: 'client-a' });
    const { handle, execute } = fixture({
      audit,
      rateLimiter: createApplicationMcpRateLimiter({ anonymous: { limit: 1, windowSeconds: 60 }, principal: { limit: 10, windowSeconds: 60 }, client: { limit: 10, windowSeconds: 60 } }),
      admitRequest: async () => admission,
    });
    const auth = { authorization: 'Bearer valid' };
    await handle(modernRequest('tools/call', { name: 'browse', arguments: { query: 'river' } }));
    await handle(modernRequest('tools/call', { name: 'browse', arguments: { query: 'river' } }));
    const requestState = 'approval-0123456789abcdef';
    execute.mockImplementation(async ({ approvalState, approved }) => {
      if (approvalState === 'denied-0123456789abcdef') throw new ApplicationApprovalRefusedError('denied');
      if (approvalState !== requestState) throw new ApplicationApprovalRequiredError({ url: 'https://app.example.test/approvals/a1', message: 'Approve?', requestState });
      approved?.({ path: 'user-confirmed', reviewId: requestState, decidedAt: '2026-11-18T12:00:00.000Z', consumedAt: '2026-11-18T12:01:00.000Z' });
      return { entries: ['renamed'] };
    });
    await handle(modernRequest('tools/call', { name: 'rename', arguments: { name: 'x' } }, auth));
    await handle(modernRequest('tools/call', { name: 'rename', arguments: { name: 'x' }, requestState }, auth));
    await handle(modernRequest('tools/call', { name: 'rename', arguments: { name: 'x' }, requestState: 'denied-0123456789abcdef' }, auth));
    expect(records.map((record) => [record.tool, record.outcome, record.reason])).toEqual([
      ['browse', 'complete', undefined],
      ['browse', 'rate-limited', 'anonymous'],
      ['rename', 'approval-required', undefined],
      ['rename', 'complete', undefined],
      ['rename', 'approval-refused', 'denied'],
    ]);
    expect(records[0]?.onBehalfOf).toBeUndefined();
    expect(records[3]).toMatchObject({
      server: { id: 'catalog', name: 'catalog', version: 'server-1' },
      operation: { id: protectedOperation().id, version: protectedOperation().version },
      catalogRevision: 'catalog-1',
      onBehalfOf: admission.principal.identity,
      principalId: admission.principal.id,
      clientId: 'client-a',
      authorityRevision: 'authority-1',
      argumentsDigest: applicationMcpArgumentsDigest({ name: 'x' }),
      approval: { path: 'user-confirmed', reviewId: requestState },
    });
    expect(JSON.stringify(records)).not.toContain('"name":"x"');
  });

  it('derives tool hints from the operation kind', () => {
    expect(applicationMcpToolAnnotations({ kind: 'query' })).toEqual({ readOnlyHint: true, openWorldHint: false });
    expect(applicationMcpToolAnnotations({ kind: 'model.create' })).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(applicationMcpToolAnnotations({ kind: 'model.delete' })).toMatchObject({ destructiveHint: true, idempotentHint: true });
    expect(applicationMcpToolAnnotations({ kind: 'workflow.start' })).toMatchObject({ openWorldHint: true });
  });
});

function fixture(options: {
  readonly catalog?: ApplicationMcpCatalogSource;
  readonly admitRequest?: (request: Request) => Promise<ApplicationRequestAdmission>;
  readonly placementAudience?: string;
  readonly rateLimiter?: ApplicationMcpRateLimiter;
  readonly audit?: ApplicationMcpCallAudit;
  readonly requireAudit?: boolean;
  readonly anonymousNetwork?: (request: Request) => string | undefined;
} = {}) {
  const execute = vi.fn<ApplicationMcpOperationExecutor['execute']>(async ({ arguments: input }) => {
    const value = input as Record<string, JsonValue>;
    return { entries: [String(value.query ?? value.term ?? value.name)] };
  });
  const runtime = new ApplicationMcpServerRuntime({
    application: 'neutral',
    definition: {
      apiVersion: 'archimancy.mcpServer/v1alpha1',
      id: 'catalog',
      name: 'catalog',
      revision: 'server-1',
      endpoint,
      resource: endpoint,
      audience: endpoint,
      authorizationServers: ['https://identity.example.test'],
      scopes: ['operations:invoke'],
      title: 'Catalog',
      description: 'Browse a neutral catalog.',
    },
    catalog: options.catalog ?? {
      served: async () => [catalogSnapshot('catalog-1', 'active', [anonymousQuery(), protectedOperation()])],
    },
    executor: { execute },
    ...(options.placementAudience ? { placementAudience: options.placementAudience } : {}),
    ...(options.rateLimiter ? { rateLimiter: options.rateLimiter } : {}),
    ...(options.audit ? { audit: options.audit } : {}),
    ...(options.requireAudit ? { requireAudit: true } : {}),
  });
  const handle = createApplicationMcpHttpHandler({
    runtime,
    ...(options.anonymousNetwork ? { anonymousNetwork: options.anonymousNetwork } : {}),
    ...(options.admitRequest ? { admitRequest: options.admitRequest } : {}),
  });
  return { runtime, handle, execute };
}

function modernRequest(
  method: string,
  params: Record<string, JsonValue>,
  headers: Record<string, string> = {},
): Request {
  const name = typeof params.name === 'string' ? params.name : undefined;
  const meta = params._meta && typeof params._meta === 'object' ? params._meta : {};
  return new Request(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': modern,
      'mcp-method': method,
      ...(name ? { 'mcp-name': name } : {}),
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          ...meta,
          'io.modelcontextprotocol/protocolVersion': modern,
          'io.modelcontextprotocol/clientInfo': { name: 'test-client', version: '1.0.0' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
}

function legacyRequest(
  method: string,
  params: Record<string, JsonValue>,
  withVersionHeader = true,
): Request {
  return new Request(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(withVersionHeader ? { 'mcp-protocol-version': legacy } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method, params }),
  });
}

function admissionFixture(
  override: Partial<ApplicationAdmittedPrincipal> = {},
  scopes: readonly string[] = ['operations:invoke'],
): ApplicationRequestAdmission {
  return {
    scopes,
    principal: {
      id: 'principal-viewer',
      identity: {
        id: 'identity-viewer',
        kind: 'human',
        issuer: 'https://identity.example.test',
        subject: 'viewer',
      },
      kind: 'human',
      authenticationMethod: 'oauth-access-token',
      audience: [endpoint],
      trustedContextDigest: 'context-1',
      catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1',
      admittedAt: '2026-07-29T00:00:00.000Z',
      expiresAt: '2026-07-29T01:00:00.000Z',
      ...override,
    },
    trustedContext: {},
  };
}

function anonymousQuery(): ApplicationOperationDescriptor {
  return withMcp({
    apiVersion: 'archimancy.operation/v1alpha1',
    id: 'archimancy://queries/EntryBrowse/query',
    version: 'v1',
    name: 'browse',
    kind: 'query',
    input: schema({
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false,
    }),
    output: schema({
      type: 'object',
      properties: { entries: { type: 'array', items: { type: 'string' } } },
      required: ['entries'],
    }),
    errors: {},
    authority: {
      classification: 'public',
      anonymousAccess: true,
      grantable: false,
      delegable: false,
      checks: ['admission'],
      defaultScope: { kind: 'all' },
    },
    transports: [],
    placement: { nodeId: 'query.browse', runtime: 'server' },
  }, 'Browse entries');
}

function protectedOperation(): ApplicationOperationDescriptor {
  return withMcp({
    ...anonymousQuery(),
    id: 'archimancy://models/Entry/operations/rename',
    name: 'rename',
    kind: 'model.update',
    input: schema({
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
    }),
    authority: {
      classification: 'assigned',
      grantable: true,
      delegable: false,
      checks: ['admission', 'execution'],
      defaultScope: { kind: 'all' },
    },
    transports: [],
  });
}

function withMcp(
  operation: ApplicationOperationDescriptor,
  title?: string,
  scopes?: readonly string[],
): ApplicationOperationDescriptor {
  return {
    ...operation,
    transports: [{
      id: `mcp.catalog.${operation.name}`,
      transport: 'mcp',
      server: 'catalog',
      mcp: {
        server: 'catalog',
        tool: operation.name,
        schemaRevision: `${operation.input.digest}:${operation.output.digest}`,
        ...(title ? { title } : {}),
        ...(scopes ? { scopes } : {}),
      },
    }],
  };
}

function schema(value: Record<string, JsonValue>) {
  return {
    digest: `sha256:${JSON.stringify(value).length}:${Object.keys(value.properties ?? {}).join(',')}`,
    schema: value,
  };
}

function catalogSnapshot(
  revision: string,
  state: ApplicationMcpCatalogSnapshot['state'],
  operations: readonly ApplicationOperationDescriptor[],
): ApplicationMcpCatalogSnapshot {
  return { revision, state, operations };
}
