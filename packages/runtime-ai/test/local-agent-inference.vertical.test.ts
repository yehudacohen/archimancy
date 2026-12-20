import { chat, toolDefinition } from '@tanstack/ai';
import { type } from 'arktype';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeCodexRound, localAgentInferenceHandler } from '../../../scripts/local-agent-inference.js';
import { applicationAITextAdapter } from '../src/index.js';

const usage = { prompt_tokens: 2, completion_tokens: 4, total_tokens: 6 };
const reply = (text: string) => ({ text, toolName: '', toolArguments: '', usage });

const adapter = () => applicationAITextAdapter({
  kind: 'openai-compatible',
  name: 'local',
  model: 'codex-local',
  baseUrl: 'http://127.0.0.1:8348/v1',
  maximumRetries: 0,
});

function connect(handler: ReturnType<typeof localAgentInferenceHandler>) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => handler(new Request(input, init)));
}

const textChat = [{ role: 'user' as const, content: 'Check one seal.' }];

afterEach(() => vi.unstubAllGlobals());

describe('development local agent inference', () => {
  it('decodes actual CLI token counts and refuses any CLI tool action', () => {
    const turn = [
      { type: 'thread.started', thread_id: 'fixture' },
      { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(reply('Ready')) } },
      { type: 'turn.completed', usage: { input_tokens: 2, output_tokens: 4 } },
    ];
    const jsonl = (events: readonly unknown[]) => events.map(event => JSON.stringify(event)).join('\n');
    expect(decodeCodexRound(jsonl(turn))).toEqual(reply('Ready'));
    expect(() => decodeCodexRound(jsonl([
      { type: 'item.started', item: { type: 'command_execution' } }, ...turn,
    ]))).toThrow('Unexpected Codex action.');
    expect(() => decodeCodexRound(jsonl(turn.slice(0, -1)))).toThrow('Incomplete Codex turn.');
  });

  it('returns structured output through the existing compatible provider', async () => {
    const run = vi.fn(async (_prompt: string) => reply('{"status":"ready"}'));
    connect(localAgentInferenceHandler(run));
    const result = await chat({ adapter: adapter(), messages: textChat, outputSchema: type({ status: "'ready'" }) });
    expect(result).toEqual({ status: 'ready' });
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.lastCall?.[0]).toContain('"response_format"');
  });

  it('lets TanStack own tool execution and pass the result into the next round', async () => {
    const run = vi.fn(async (_prompt: string) => reply('The seal is intact.')).mockResolvedValueOnce({
      ...reply(''), toolName: 'inspect_seal', toolArguments: '{"tag":"A-1"}',
    });
    connect(localAgentInferenceHandler(run));
    const inspect = vi.fn(() => ({ status: 'intact' }));
    const tool = toolDefinition({
      name: 'inspect_seal', description: 'Inspect a seal by its tag.',
      inputSchema: type({ tag: 'string' }), outputSchema: type({ status: 'string' }),
    }).server(inspect);
    const chunks = [];
    for await (const chunk of chat({ adapter: adapter(), messages: textChat, tools: [tool] })) chunks.push(chunk);
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ tag: 'A-1' }, expect.anything());
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.lastCall?.[0]).toContain('intact');
    expect(chunks.filter(chunk => chunk.type === 'TEXT_MESSAGE_CONTENT').map(chunk => chunk.delta).join('')).toBe('The seal is intact.');
    expect(chunks.some(chunk => chunk.type === 'RUN_ERROR')).toBe(false);
  });

  it('rejects undeclared calls and stops an aborted round', async () => {
    const handler = localAgentInferenceHandler(async (_prompt, signal) => {
      if (signal.aborted) throw signal.reason;
      return { ...reply(''), toolName: 'undeclared', toolArguments: '{}' };
    });
    const request = (signal?: AbortSignal) => new Request('http://127.0.0.1:8348/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'codex-local', messages: textChat }), ...(signal ? { signal } : {}),
    });
    await expect(handler(request())).resolves.toHaveProperty('status', 502);
    const controller = new AbortController();
    controller.abort();
    await expect(handler(request(controller.signal))).resolves.toHaveProperty('status', 504);
  });
});
