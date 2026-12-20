// A transaction-locked participant query reads at most 101 rows. A literal or
// constant limit above that is refused when the application type-checks, with
// the runtime's code, instead of on the first command at runtime.
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { applicationModelCommandParticipantQueryLimit, type ApplicationModelCommandParticipantClient } from '../src/application-models.js';
import type { DrizzleApplicationModelApi } from '../src/native-models.js';

const records = pgTable('neutral_records', { id: text('id').primaryKey(), kind: text('kind') });

it('refuses a constant participant query limit above the transaction cap at type-check', async () => {
  const limits: number[] = [];
  const client = { query: async (options: { readonly limit: number }) => { limits.push(options.limit); return { items: [] }; } };
  // typecast: a recording stand-in for the participant client; only query is called.
  const participant = client as unknown as ApplicationModelCommandParticipantClient;
  const pageSize = 100;
  const tooMany = 500;
  await participant.query({ where: {}, limit: 1 });
  await participant.query({ limit: 101 });
  await participant.query({ limit: pageSize });
  // A computed number is checked by the runtime, not refused here.
  const requested: number = limits.length * 1_000;
  await participant.query({ limit: requested });
  // @ts-expect-error COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID: one more than the cap.
  await participant.query({ limit: 102 });
  // @ts-expect-error COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID: a constant above the cap.
  await participant.query({ where: {}, limit: tooMany });
  // @ts-expect-error COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID: zero rows.
  await participant.query({ limit: 0 });
  expect(applicationModelCommandParticipantQueryLimit).toBe(101);
  expect(limits).toEqual([1, 101, 100, 3000, 102, 500, 0]);
});

it('refuses a constant model find limit above the transaction cap at type-check', async () => {
  const limits: number[] = [];
  const handle = { find: async (options: { readonly limit: number }) => { limits.push(options.limit); return []; } };
  // typecast: a recording stand-in for a native model handle; only find is called.
  const model = handle as unknown as DrizzleApplicationModelApi<typeof records>;
  await model.find({ where: { kind: 'neutral' }, limit: 101 });
  // @ts-expect-error COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID: a literal above the cap.
  await model.find({ where: { kind: 'neutral' }, limit: 1_024 });
  expect(limits).toEqual([101, 1024]);
});
