import { app, privateProviderOperation } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { httpSpamCheck, type InboundMessage, keywordSpamCheck, SpamCheck, type SpamVerdict } from './spam-check.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });
const workflow = application.workflow;

// Each profile binds the same named capability to a different provider.
const inbound = SpamCheck.named('inbound');
application.profile('local', profile =>
  profile.provide(inbound, keywordSpamCheck({ blockedWords: ['lottery', 'wire transfer'], threshold: 2 })));
application.profile('cluster', profile =>
  profile.provide(inbound, httpSpamCheck({ endpoint: 'https://spam.example.com/v1/score', secretName: 'spam-check', key: 'apiKey' })));

// The program calls the capability. The compiler binds this call to the provider the profile selected.
const scoreMessage = privateProviderOperation<SpamCheck, [InboundMessage], Promise<SpamVerdict>>(
  application.inject(inbound),
  'score',
);

export const screenMessage = workflow(
  'messages.screen.v1',
  {
    input: type({ messageId: 'string', subject: 'string', body: 'string' }),
    output: type({ spam: 'boolean', score: 'number' }),
  },
  { retries: 3, idempotencyKey: input => input.messageId },
  async input => scoreMessage({ subject: input.subject, body: input.body }),
);

export const composition = application.composition;
