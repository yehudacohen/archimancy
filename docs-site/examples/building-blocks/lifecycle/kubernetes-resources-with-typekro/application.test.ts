import { expect, it } from 'vitest';
import { application } from './application.js';

it('adds the inbox settings to every installation, filled from its spec', () => {
  const yaml = application.composition.factory('kro').toYaml();
  expect(yaml).toContain('name: inbox-settings');
  expect(yaml).toContain('team: ${schema.spec.team}');
  expect(yaml).toContain('name: brand-kit');
});
