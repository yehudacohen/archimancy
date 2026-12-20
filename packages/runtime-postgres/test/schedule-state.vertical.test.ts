// typecast-file-boundary: Test stub adapts an in-memory query map to ApplicationPostgresSql.
import { ApplicationQueryBudgetExceededError, schedule, type } from '@archimancy/archimancy';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { describe, expect, it } from 'vitest';
import { executePostgresApplicationScheduleAdmission } from '../src/schedule-occurrence.js';
import {
	applicationScheduleStateLockKeysForTest,
	applicationScheduleStatePostgresSchemaStatements,
	createPostgresApplicationScheduleStateAuthority,
} from '../src/schedule-state.js';

describe('PostgreSQL application schedule state authority', () => {
	it('declares the monotonic fencing_revision column in its additive schema statements', () => {
		const sql = applicationScheduleStatePostgresSchemaStatements.join('\n');
		expect(sql).toContain('fencing_revision bigint');
	});

	it('encodes advisory lock identities without PostgreSQL-invalid NUL bytes', () => {
		const keys = applicationScheduleStateLockKeysForTest(
			{ applicationId: 'demo', environmentId: 'production' },
			'workspace-digest.v1',
			'workspace-a',
		);

		expect(keys).toEqual([
			'["demo","production"]',
			'["workspace-digest.v1","workspace-a"]',
		]);
		expect(keys.every((key) => !key.includes('\0'))).toBe(true);
	});

	it('keeps identities injective across delimiter-like inputs', () => {
		const left = applicationScheduleStateLockKeysForTest(
			{ applicationId: 'a', environmentId: 'b:c' },
			'd:e',
			'f',
		);
		const right = applicationScheduleStateLockKeysForTest(
			{ applicationId: 'a:b', environmentId: 'c' },
			'd',
			'e:f',
		);

		expect(left).not.toEqual(right);
	});

	it('allows fixed schedules to update to a lexicographically smaller digest revision while still rejecting stale dynamic revisions', async () => {
		const rows = new Map<string, Record<string, unknown>>();
		const handleQuery = async (query: string, values: readonly unknown[]) => {
			if (query.includes('to_regclass')) {
				return [{ present: 1 }];
			}
			if (query.includes('FROM archimancy_schedule_instances') && query.includes('FOR UPDATE')) {
				const key = `${String(values[2])}:${String(values[3])}`;
				const found = rows.get(key);
				return found ? [found] : [];
			}
			if (query.includes('INSERT INTO archimancy_schedule_instances')) {
				const key = `${String(values[2])}:${String(values[3])}`;
				rows.set(key, {
					application_id: values[0],
					environment_id: values[1],
					definition_id: values[2],
					instance_id: values[3],
					revision: values[4],
					fencing_revision: values[5],
					digest: values[6],
					state: 'active',
					projection_state: 'pending',
					desired: values[7],
					management: values[8],
					authority_pause: null,
					updated_at: new Date().toISOString(),
				});
				return [];
			}
			return [];
		};
		const sql = Object.assign(
			(strings: TemplateStringsArray, ...values: unknown[]) => handleQuery(strings.join('?'), values),
			{
				begin: async <T>(fn: (tx: ApplicationPostgresSql) => Promise<T>) => fn(sql),
				json: (value: unknown) => value,
				unsafe: async (query: string, values: readonly unknown[] = []) => handleQuery(query, values),
				end: async () => {},
			},
		) as unknown as ApplicationPostgresSql;

		const authority = createPostgresApplicationScheduleStateAuthority({
			sql,
			applicationId: 'demo',
			environmentId: 'staging',
		});

		const fixed = schedule({ id: 'fixed.reconcile.v1', every: '1h' }, async () => ({ ok: true })).definition;
		await expect(authority.reconcile({
			definition: fixed,
			instance: { id: 'fixed', revision: '7d42f08100000000000000000000000000000000000000000000000000000000', input: {}, every: '1h' },
		})).resolves.toMatchObject({ state: 'created' });
		await expect(authority.reconcile({
			definition: { ...fixed, every: '10m' },
			instance: { id: 'fixed', revision: '2d23020c00000000000000000000000000000000000000000000000000000000', input: {}, every: '10m' },
		})).resolves.toMatchObject({
			state: 'updated',
			revision: '2d23020c00000000000000000000000000000000000000000000000000000000',
		});

		const dynamic = schedule({ id: 'dynamic.reconcile.v1', input: type({}) }, async () => ({ ok: true })).definition;
		await expect(authority.reconcile({
			definition: dynamic,
			instance: { id: 'item-1', revision: 'rev-2', input: {}, every: '1h' },
		})).resolves.toMatchObject({ state: 'created' });
		await expect(authority.reconcile({
			definition: dynamic,
			instance: { id: 'item-1', revision: 'rev-1', input: {}, every: '10m' },
		})).rejects.toThrow(/is stale; current revision is rev-2/u);
	});

	it('marks ApplicationQueryBudgetExceededError failures terminal on attempt 1 so the overlap lease is released immediately', async () => {
		const updates: Array<{ readonly text: string; readonly values: readonly unknown[] }> = [];
		const handleQuery = async (text: string, values: readonly unknown[]) => {
			if (text.includes('to_regclass')) {
				return [{ present: 1 }];
			}
			if (text.includes('INSERT INTO archimancy_schedule_occurrences')) {
				return [{ occurrence_id: values[0] }];
			}
			if (text.includes('UPDATE archimancy_schedule_occurrences')) {
				updates.push({ text, values });
				return [{ occurrence_id: values[2] ?? 'occ-1' }];
			}
			return [];
		};
		const sql = Object.assign(
			(strings: TemplateStringsArray, ...values: unknown[]) => handleQuery(strings.join('?'), values),
			{
				begin: async <T>(fn: (tx: ApplicationPostgresSql) => Promise<T>) => fn(sql),
				json: (value: unknown) => value,
				unsafe: async (query: string, values: readonly unknown[] = []) => handleQuery(query, values),
				end: async () => {},
			},
		) as unknown as ApplicationPostgresSql;

		const budgetedSchedule = schedule(
			{ id: 'job.budget-terminal.v1', every: '1m', overlap: 'skip', retry: { maxAttempts: 3, maximumAge: '5m' } },
			async () => {
				throw new ApplicationQueryBudgetExceededError('ItemSummary.refresh', 'snapshot', 60_000);
			},
		);

		const scheduledAt = new Date().toISOString();
		const receipt = await executePostgresApplicationScheduleAdmission({
			sql,
			handle: budgetedSchedule as never,
			admission: {
				schemaVersion: 'archimancy.scheduleAdmission/v1alpha1',
				applicationId: 'demo',
				environmentId: 'staging',
				definitionId: 'job.budget-terminal.v1',
				instanceId: 'fixed',
				input: {},
				scheduledAt,
				admittedAt: scheduledAt,
				attempt: 1,
				schedulerExecutionId: `rivet:job.budget-terminal.v1:fixed:${scheduledAt}`,
			},
		});

		expect(receipt.state).toBe('failed');
		expect(receipt.error?.name).toBe('ApplicationQueryBudgetExceededError');
		// Terminal completion updates `state = 'skipped'` and `lease_until = NULL`, NOT leaving `state = 'running'`.
		expect(updates.some((u) => u.text.includes('SET state =') && u.text.includes('lease_until = NULL'))).toBe(true);
	});
});
