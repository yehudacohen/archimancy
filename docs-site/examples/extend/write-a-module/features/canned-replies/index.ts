// Saved replies that support leads write once and agents reuse. The module owns its table, its model and its
// route; an application adds all of it with one include.
import { module, type } from '@archimancy/archimancy';
import { cannedReplies } from './schema.js';

export const cannedRepliesModule = module('canned-replies', { schema: { cannedReplies } }, application => {
  const CannedReply = cannedReplies;
  const http = application.http('canned-replies');

  // Only a support lead may add a reply.
  const addCannedReply = http.post('add-canned-reply', '/canned-replies', {
    input: type({ team: 'string > 0', title: 'string > 0', body: 'string > 0' }),
    output: type({ id: 'string' }),
    authorize: (_request, context) => context.principal.roles?.includes('support-lead') === true,
  }, async request => {
    const reply = await CannedReply.create({ id: crypto.randomUUID(), ...request.input });
    return { id: reply.value.id };
  });

  // The module's public exports. Everything else stays inside it.
  return { CannedReply, addCannedReply };
});
