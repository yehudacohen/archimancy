import { expect, it, vi } from 'vitest';
import { createAnalyticsRumRuntime } from '../src/analytics-rum.js';

const record = {
  id: 'f'.repeat(64),
  occurredAt: '2026-01-01T00:00:00.000Z',
  measurement: { kind: 'vital', metric: 'LCP', value: 1500 },
} as const;

it('reports through a selected monitor without a user or session identifier', async () => {
  const put = vi.fn(async () => {});
  const monitorId = '00000000-0000-4000-a000-000000000000';
  const rum = createAnalyticsRumRuntime({
    kind: 'cloudwatch', region: 'us-east-1', monitorId, applicationVersion: '1.0.0',
  }, put);
  await rum.send(record);
  expect(put).toHaveBeenCalledWith({
    Id: monitorId,
    BatchId: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
    AppMonitorDetails: { id: monitorId, version: '1.0.0' },
    UserDetails: {},
    RumEvents: [{
      id: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
      timestamp: new Date(record.occurredAt),
      type: 'com.amazon.rum.largest_contentful_paint_event',
      details: JSON.stringify({ version: '1.0.0', value: 1500 }),
    }],
  }, expect.any(AbortSignal));
});

it('permits an explicitly disabled profile without a transport', async () => {
  const put = vi.fn(async () => {});
  await createAnalyticsRumRuntime({ kind: 'disabled' }, put).send(record);
  expect(put).not.toHaveBeenCalled();
});
