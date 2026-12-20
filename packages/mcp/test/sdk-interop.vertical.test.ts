// typecast-file-boundary: The official SDK returns loosely typed tool results that the test inspects structurally.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ApplicationOperationDescriptor, JsonValue } from '@archimancy/core';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApplicationMcpServerRuntime,
  createApplicationMcpHttpHandler,
} from '../src/index.js';

const path = '/__archimancy/mcp/catalog';
let server: Server;
let url: URL;

beforeAll(async () => {
  const runtime = new ApplicationMcpServerRuntime({
    application: 'neutral',
    definition: {
      apiVersion: 'archimancy.mcpServer/v1alpha1',
      id: 'catalog',
      name: 'catalog',
      revision: 'server-1',
      endpoint: 'http://localhost/mcp',
      resource: 'http://localhost/mcp',
      audience: 'http://localhost/mcp',
      authorizationServers: [],
      scopes: ['operations:invoke'],
    },
    catalog: { served: async () => [{ revision: 'catalog-1', state: 'active', operations: [browse()] }] },
    executor: {
      async execute({ arguments: input, caller }) {
        expect(caller).toEqual({ kind: 'anonymous' });
        return [{ id: `entry-${(input as { topic: string }).topic}` }];
      },
    },
  });
  const handle = createApplicationMcpHttpHandler({ runtime, path });
  server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const response = await handle(new Request(`http://127.0.0.1${incoming.url}`, {
      method: incoming.method ?? 'GET',
      headers: Object.entries(incoming.headers).flatMap(([name, value]) =>
        typeof value === 'string' ? [[name, value] as [string, string]] : []),
      ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
    }));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('official MCP TypeScript client interoperability', () => {
  it.each([
    ['2026-07-28', { versionNegotiation: { mode: { pin: '2026-07-28' } } }],
    ['2025-11-25', {}],
  ] as const)('discovers, lists and calls an anonymous query over %s', async (era, options) => {
    const client = new Client({ name: 'interop-test', version: '1.0.0' }, options);
    await client.connect(new StreamableHTTPClientTransport(url));
    try {
      if (era === '2026-07-28') {
        expect(client.getDiscoverResult()?.supportedVersions).toEqual(['2026-07-28', '2025-11-25']);
      }
      const { tools } = await client.listTools();
      expect(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([['browse', true]]);
      const result = await client.callTool({ name: 'browse', arguments: { topic: 'optics' } });
      // 2025-11-25 structured results must be objects, so arrays arrive as text only.
      const value = era === '2026-07-28'
        ? result.structuredContent
        : JSON.parse((result.content as { text: string }[])[0]?.text ?? 'null');
      expect(value).toEqual([{ id: 'entry-optics' }]);
    } finally {
      await client.close();
    }
  });
});

function browse(): ApplicationOperationDescriptor {
  const input = { type: 'object', properties: { topic: { type: 'string' } }, required: ['topic'] } satisfies JsonValue;
  const output = { type: 'array', items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } } satisfies JsonValue;
  return {
    apiVersion: 'archimancy.operation/v1alpha1',
    id: 'archimancy://queries/browse/query',
    version: 'v1',
    name: 'browse',
    kind: 'query',
    input: { digest: 'sha256:input', schema: input },
    output: { digest: 'sha256:output', schema: output },
    errors: {},
    authority: {
      classification: 'public',
      anonymousAccess: true,
      grantable: false,
      delegable: false,
      checks: ['admission'],
      defaultScope: { kind: 'all' },
    },
    transports: [{
      id: 'mcp.catalog.browse',
      transport: 'mcp',
      server: 'catalog',
      mcp: { server: 'catalog', tool: 'browse', schemaRevision: 'sha256:input:sha256:output' },
    }],
    placement: { nodeId: 'query.browse', runtime: 'server' },
  };
}
