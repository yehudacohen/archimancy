import assert from 'node:assert/strict';

/** Exercise the real SDK and TanStack protocol conversion using a controlled HTTP transport. */
export async function verifyCompatibleProvider(applicationAITextAdapter, chat, api) {
  const originalFetch = globalThis.fetch;
  const requests = [];
  const text = 'A compatible provider replied.';
  const events = api === 'responses' ? [
    { type: 'response.created', response: { id: 'response-1', model: 'fixture-model' } },
    { type: 'response.output_text.delta', item_id: 'message-1', output_index: 0, content_index: 0, delta: text },
    { type: 'response.completed', response: { id: 'response-1', status: 'completed', output: [], usage: { input_tokens: 2, output_tokens: 5, total_tokens: 7 } } },
  ] : [
    { id: 'completion-1', object: 'chat.completion.chunk', created: 1, model: 'fixture-model', choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] },
    { id: 'completion-1', object: 'chat.completion.chunk', created: 1, model: 'fixture-model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  ];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push({ url: request.url, authorization: request.headers.get('authorization'), body: await request.json() });
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  try {
    const adapter = applicationAITextAdapter({
      kind: 'openai-compatible', name: 'fixture', model: 'fixture-model',
      baseUrl: 'https://provider.invalid/v1/', api, maximumRetries: 0, timeoutMs: 1000,
    });
    const chunks = [];
    for await (const chunk of chat({ adapter, messages: [{ role: 'user', content: 'Reply once.' }], runId: 'run-fixture', threadId: 'thread-fixture' })) chunks.push(chunk);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, `https://provider.invalid/v1/${api === 'responses' ? 'responses' : 'chat/completions'}`);
    assert.equal(requests[0].authorization, 'Bearer archimancy-managed-gateway');
    assert.equal(requests[0].body.model, 'fixture-model');
    assert.equal(requests[0].body.stream, true);
    assert.equal(chunks.filter(chunk => chunk.type === 'TEXT_MESSAGE_CONTENT').map(chunk => chunk.delta).join(''), text);
    assert.equal(chunks.filter(chunk => chunk.type === 'RUN_ERROR').length, 0);
    assert.ok(chunks.some(chunk => chunk.type === 'RUN_FINISHED'));
    assert.ok(chunks.some(chunk => chunk.type === 'RUN_STARTED'));
    // Base 0.9.14's Responses path preserves this ID; Chat Completions generates
    // its own ID. This dependency repair preserves that upstream behavior.
    if (api === 'responses') assert.ok(chunks.some(chunk => chunk.type === 'RUN_STARTED' && chunk.runId === 'run-fixture'));
    return { api, requests: requests.length, text, completed: true };
  } finally {
    globalThis.fetch = originalFetch;
  }
}
