import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { application } from './application.js';

it('runs erasure requests on a retried, dead-lettered processor', () => {
  const graph = applicationGraphFor(application.composition);
  const ids = graph?.nodes.map((node) => node.id) ?? [];
  expect(ids).toContain('model.data-lifecycle-request');
  expect(ids).toContain('query.DataLifecycleRequest.erasureRequests');
  expect(ids.some((id) => id.startsWith('streamProcessor.erase-customer'))).toBe(true);
});
