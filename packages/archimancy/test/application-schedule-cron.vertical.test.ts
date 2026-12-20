import {
  createDeterministicApplicationScheduleRuntime,
  registerFixedApplicationSchedule,
  schedule,
} from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import * as maintainedSchedule from '../src/application-schedule.js';

// Public registration and one-minute injected clocks exercise real occurrence
// admission, handler execution and duplicate suppression without providers.
const cases = [
  {
    label: 'month day alone',
    cron: '0 9 1 * 1',
    at: '2026-01-01T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'weekday alone',
    cron: '0 9 1 * 1',
    at: '2026-01-05T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'both restricted days once',
    cron: '0 9 1 * 1',
    at: '2026-06-01T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'neither restricted day',
    cron: '0 9 1 * 1',
    at: '2026-01-06T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'wildcard month day does not override weekday',
    cron: '0 9 * * 1',
    at: '2026-01-01T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'wildcard month day follows weekday',
    cron: '0 9 * * 1',
    at: '2026-01-05T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'wildcard weekday follows month day',
    cron: '0 9 1 * *',
    at: '2026-01-01T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'wildcard weekday does not override month day',
    cron: '0 9 1 * *',
    at: '2026-01-05T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'both wildcard days',
    cron: '0 9 * * *',
    at: '2026-01-06T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'explicit full range stays restricted',
    cron: '0 9 1-31 * 1',
    at: '2026-01-06T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'unit wildcard step stays unrestricted',
    cron: '0 9 */1 * 1',
    at: '2026-01-01T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'unit wildcard step follows weekday',
    cron: '0 9 */1 * 1',
    at: '2026-01-05T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'list containing wildcard stays unrestricted',
    cron: '0 9 1,*/1 * 1',
    at: '2026-01-01T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'stepped wildcard month day alone',
    cron: '0 9 */2 * 1',
    at: '2026-01-01T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'stepped wildcard weekday alone',
    cron: '0 9 */2 * 1',
    at: '2026-01-12T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'stepped wildcard neither day',
    cron: '0 9 */2 * 1',
    at: '2026-01-06T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'stepped weekday preserves month day',
    cron: '0 9 1 * */2',
    at: '2026-01-01T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'stepped weekday alternative',
    cron: '0 9 1 * */2',
    at: '2026-01-06T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'stepped weekday neither day',
    cron: '0 9 1 * */2',
    at: '2026-01-05T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'unit weekday wildcard follows month day',
    cron: '0 9 1 * */1',
    at: '2026-01-05T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'listed month day alternative',
    cron: '0 9 1,15 * 1,5',
    at: '2026-01-15T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'listed weekday alternative',
    cron: '0 9 1,15 * 1,5',
    at: '2026-01-02T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'listed day rejection',
    cron: '0 9 1,15 * 1,5',
    at: '2026-01-06T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'minute still constrains day union',
    cron: '0 9 1 * 1',
    at: '2026-01-05T09:01:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'hour still constrains day union',
    cron: '0 9 1 * 1',
    at: '2026-01-05T10:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'month still constrains day union',
    cron: '0 9 1 2 1',
    at: '2026-01-05T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'single-start minute step advances',
    cron: '5/10 9 * * *',
    at: '2026-01-01T09:15:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'single-start minute step rejects off-step',
    cron: '5/10 9 * * *',
    at: '2026-01-01T09:16:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'single-start minute step reaches upper bound',
    cron: '5/10 9 * * *',
    at: '2026-01-01T09:55:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'single-start hour step advances',
    cron: '0 9/6 * * *',
    at: '2026-01-01T15:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'single-start hour step does not wrap',
    cron: '0 9/6 * * *',
    at: '2026-01-01T03:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'single-start month day step advances',
    cron: '0 9 2/10 * *',
    at: '2026-01-12T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'single-start month day step rejects off-step',
    cron: '0 9 2/10 * *',
    at: '2026-01-13T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'single-start month step advances',
    cron: '0 9 * 2/3 *',
    at: '2026-05-01T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'single-start month step rejects off-step',
    cron: '0 9 * 2/3 *',
    at: '2026-06-01T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'single-start weekday step advances',
    cron: '0 9 * * 1/2',
    at: '2026-01-07T09:00:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'single-start weekday step rejects off-step',
    cron: '0 9 * * 1/2',
    at: '2026-01-06T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'single-start weekday step does not wrap Sunday',
    cron: '0 9 * * 1/2',
    at: '2026-01-04T09:00:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'bounded range step reaches end',
    cron: '5-25/10 9 * * *',
    at: '2026-01-01T09:25:00Z',
    expected: true,
    timezone: 'UTC',
  },
  {
    label: 'bounded range step does not extend',
    cron: '5-25/10 9 * * *',
    at: '2026-01-01T09:35:00Z',
    expected: false,
    timezone: 'UTC',
  },
  {
    label: 'local weekday differs from UTC day',
    cron: '30 23 1 * 1',
    at: '2026-01-06T07:30:00Z',
    expected: true,
    timezone: 'America/Los_Angeles',
  },
  {
    label: 'local month day differs from UTC day',
    cron: '30 23 1 * 1',
    at: '2026-01-02T07:30:00Z',
    expected: true,
    timezone: 'America/Los_Angeles',
  },
  {
    label: 'local neither-day rejection',
    cron: '30 23 1 * 1',
    at: '2026-01-07T07:30:00Z',
    expected: false,
    timezone: 'America/Los_Angeles',
  },
] as const;

describe('deterministic standard five-field cron', () => {
  it('binds public schedule APIs to current maintained source in the workspace profile', () => {
    expect(createDeterministicApplicationScheduleRuntime).toBe(
      maintainedSchedule.createDeterministicApplicationScheduleRuntime,
    );
    expect(registerFixedApplicationSchedule).toBe(maintainedSchedule.registerFixedApplicationSchedule);
    expect(schedule).toBe(maintainedSchedule.schedule);
  });

  it.each(cases)('$label', async ({ cron, at, expected, timezone }) => {
    const instant = new Date(at);
    const clock = { now: new Date(instant.getTime() - 60_000) };
    const runtime = createDeterministicApplicationScheduleRuntime({
      applicationId: 'cron-contract', environmentId: 'neutral', now: () => clock.now,
    });
    const seen: string[] = [];
    const handle = schedule({ id: 'calendar.tick.v1', cron, timezone }, async (context) => {
      seen.push(context.scheduledAt);
    });
    await expect(registerFixedApplicationSchedule(runtime, handle)).resolves.toMatchObject({
      state: 'created', instanceId: 'fixed',
    });
    clock.now = instant;
    const receipts = await runtime.tick(instant);
    expect(seen).toEqual(expected ? [instant.toISOString()] : []);
    expect(receipts).toEqual(expected ? [expect.objectContaining({
      state: 'succeeded', attempts: 1, scheduledAt: instant.toISOString(),
    })] : []);
    await expect(runtime.tick(instant)).resolves.toEqual([]);
    expect(seen).toHaveLength(expected ? 1 : 0);
  });
});

const malformed = [
  ',1 9 * * *',
  '1, 9 * * *',
  '1,,2 9 * * *',
  '-5 9 * * *',
  '5- 9 * * *',
  '0 ,1 * * *',
  '0 1, * * *',
  '0 -5 * * *',
  '0 5- * * *',
  '0 9 * * ,1',
  '0 9 * * 1,',
  '0 9 * * -5',
  '0 9 * * 5-',
  '0 9 ,1 * *',
  '0 9 1, * *',
  '0 9 -5 * *',
  '0 9 5- * *',
  '0 9 * ,1 *',
  '0 9 * 1, *',
  '0 9 * -5 *',
  '0 9 * 5- *',
  '*/0 9 * * *',
  '5/ 9 * * *',
  '0 9 * * 1/0',
] as const;

describe('numeric cron authoring validation', () => {
  it.each(malformed)('rejects malformed field in %s', (cron) => {
    expect(() => schedule({ id: 'calendar.invalid.v1', cron }, async () => {}))
      .toThrow(/out-of-range or malformed field/u);
  });
});
