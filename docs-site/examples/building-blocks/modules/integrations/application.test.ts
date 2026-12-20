import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { application } from './application.js';

it('declares the connection model, its view and the configuring processor', () => {
  const graph = applicationGraphFor(application.composition);
  const ids = graph?.nodes.map((node) => node.id) ?? [];
  expect(ids).toContain('model.integration-connection');
  expect(ids).toContain('query.IntegrationConnection.connections');
  expect(ids.some((id) => id.startsWith('streamProcessor.configure-connection'))).toBe(true);
});
