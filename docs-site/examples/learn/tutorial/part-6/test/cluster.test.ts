import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { clusterProfile } from '../src/cluster';
import { composition } from '../src/application';

it('declares a cluster profile next to the Local environments', () => {
  expect(clusterProfile).toBeDefined();
  expect(applicationGraphFor(composition)?.nodes.length).toBeGreaterThan(0);
});
