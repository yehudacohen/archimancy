import { ApplicationJobRunError } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { SummarizeThread } from './application.js';

it('summarizes a thread and reports progress', async () => {
  const run = await SummarizeThread.start({
    ticketId: 't-1',
    messages: ['My invoice is wrong. It shows two seats.', 'Any update? We were charged again.'],
  });
  await expect(run.result()).resolves.toEqual({
    ticketId: 't-1',
    summary: 'My invoice is wrong. Any update?',
    messageCount: 2,
  });
  await expect(run.progress()).resolves.toMatchObject({ sequence: 2, value: { summarized: 2 } });
});

it('ends an empty thread with its typed error and no retry', async () => {
  const run = await SummarizeThread.start({ ticketId: 't-2', messages: [] });
  await expect(run.outcome()).resolves.toEqual({
    status: 'failed',
    failure: { kind: 'application', error: { code: 'empty-thread' } },
  });
  await expect(run.result()).rejects.toBeInstanceOf(ApplicationJobRunError);
});
