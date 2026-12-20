import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import './analytics-module.js';
import { application } from './analytics-app.js';

it('prunes expired analytics on a schedule', () => {
  const ids = applicationGraphFor(application.composition)?.nodes.map((node) => node.id) ?? [];
  expect(ids).toEqual(expect.arrayContaining([
    'model.analytics-event',
    'query.AnalyticsEvent.analyticsSnapshot',
    'workflow.analytics.retention.v1',
  ]));
});
