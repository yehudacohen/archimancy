import { expect, it } from 'vitest';
import { discoverApplicationGraph } from '../src/pipeline/index.js';

// A lifecycle processor's identity comes from its handler's name, so an
// anonymous handler is refused with the exact forms that work.
it('refuses an anonymous Model.on.create handler with the forms that work, and accepts both', async () => {
  const anonymous = await discoverApplicationGraph(new URL('./fixtures/model-create-anonymous-handler.ts', import.meta.url).pathname, 'composition');
  expect(anonymous.ok).toBe(false);
  if (anonymous.ok) return;
  expect(anonymous.error.message).toContain('`async function processCreated(event) { ... }` then `Model.on.create(processCreated)`');
  expect(anonymous.error.message).toContain("`Model.on.create('<name>', {}, handler)`");

  const named = await discoverApplicationGraph(new URL('./fixtures/model-create-named-handlers.ts', import.meta.url).pathname, 'composition');
  if (!named.ok) throw new Error(named.error.message);
  const processors = named.value.nodes.filter((node) => node.kind === 'streamProcessor').map((node) => node.name);
  expect(processors).toEqual(expect.arrayContaining([expect.stringContaining('process-created-create'), expect.stringContaining('audit-item-created')]));
}, 120_000);
