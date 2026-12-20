// The deployment contract lists the review table's columns for consumer migration checks; it must stay equal to
// the schema this package declares, so a schema change reaches consumers as a named admission refusal.
import { applicationPostgresApprovalReviewColumns, applicationPostgresApprovalTables } from '@archimancy/deployment-contract';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { applicationApprovalReviews } from '../src/schema.js';

it('declares the approval review table and columns the deployment contract checks consumers against', () => {
  // typecast: the promoted model is the Drizzle table it was declared from.
  const config = getTableConfig(applicationApprovalReviews as unknown as Parameters<typeof getTableConfig>[0]);
  expect(applicationPostgresApprovalTables).toEqual([config.name]);
  expect(config.columns.map(column => ({ column: column.name, nullable: !column.notNull })))
    .toEqual([...applicationPostgresApprovalReviewColumns]);
});
