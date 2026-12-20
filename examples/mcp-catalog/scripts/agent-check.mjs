// Drives the running example with the official MCP TypeScript client:
// a 2026-07-28 client and a 2025-11-25 client, both anonymous.
// Usage: node scripts/agent-check.mjs http://127.0.0.1:<port>/__archimancy/mcp/catalog
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const url = new URL(process.argv[2] ?? '');
const clientInfo = { name: 'archimancy-agent-check', version: '1.0.0' };

async function session(versionNegotiation) {
  const client = new Client(clientInfo, versionNegotiation ? { versionNegotiation } : {});
  await client.connect(new StreamableHTTPClientTransport(url));
  try {
    const { tools } = await client.listTools();
    const tool = tools.find((candidate) => candidate.name === 'entries_by_topic');
    assert.ok(tool, 'entries_by_topic is listed to an anonymous client');
    assert.equal(tool.annotations?.readOnlyHint, true);
    const result = await client.callTool({ name: 'entries_by_topic', arguments: { topic: 'geography' } });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    // 2025-11-25 structured results must be objects, so this array arrives as text there.
    const entries = result.structuredContent ?? JSON.parse(result.content[0].text);
    assert.deepEqual(entries.map((entry) => entry.id), ['entry-lake', 'entry-river']);
    return { discover: client.getDiscoverResult?.(), server: client.getServerVersion(), tools: tools.map((t) => t.name) };
  } finally {
    await client.close();
  }
}

const modern = await session({ mode: { pin: '2026-07-28' } });
assert.deepEqual(modern.discover?.supportedVersions, ['2026-07-28', '2025-11-25']);
console.log('2026-07-28 client:', JSON.stringify(modern));

const legacy = await session(undefined);
assert.equal(legacy.discover, undefined);
console.log('2025-11-25 client:', JSON.stringify(legacy));

const forged = await fetch(url, {
  method: 'POST',
  headers: {
    authorization: 'Bearer forged',
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': 'tools/list',
  },
  body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'tools/list',
    params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } },
  }),
});
assert.equal(forged.status, 401, 'a forged credential is refused, not treated as anonymous');
console.log('forged token:', forged.status, forged.headers.get('www-authenticate'));

const card = await fetch(new URL(`${url.pathname}/server-card`, url), {
  headers: { accept: 'application/mcp-server-card+json' },
});
assert.equal(card.headers.get('content-type'), 'application/mcp-server-card+json');
console.log('server card:', JSON.stringify(await card.json()));
