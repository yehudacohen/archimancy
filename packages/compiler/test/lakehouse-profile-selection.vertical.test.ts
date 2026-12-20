import { app, applicationGraphFor, Lakehouse, LakehouseDataset, LakehouseQuery } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import {
  discoverApplicationLakehouseDatasets,
  discoverApplicationLakehouseQueries,
} from '../src/application-lakehouse-runtime-source.js';

// A lakehouse capability provided per assembly profile stays an unresolved profile selection in a
// build that selects no profile (a preview build, for example). A build that selects a profile
// resolves it to that profile's provider first, so a profile-less build has nothing to materialize.
function profiledApplication() {
  const application = app('profiled-history');
  const HistoryToken = LakehouseDataset.named('history');
  const QueriesToken = LakehouseQuery.named('history-queries');
  application.profile('local', (profile) => {
    profile.provide(HistoryToken, Lakehouse.duckdbDataset({ root: '.archimancy/history' }));
    profile.provide(QueriesToken, Lakehouse.duckdbQueries());
  });
  application.profile('cloud', (profile) => {
    profile.provide(HistoryToken, Lakehouse.s3Dataset({ bucket: 'history', catalog: 'history', region: 'us-east-1' }));
    profile.provide(QueriesToken, Lakehouse.athenaQueries({ workgroup: 'history', region: 'us-east-1', resultLocation: 's3://history-results/' }));
  });
  application.inject(HistoryToken);
  application.inject(QueriesToken);
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('profiled application has no graph');
  return graph;
}

describe('lakehouse capabilities provided per assembly profile, built without a profile', () => {
  it('materializes no dataset instead of refusing the profile selection', () => {
    const graph = profiledApplication();
    expect(graph.nodes.some((node) =>
      node.kind === 'provider'
      && node.interface === 'LakehouseDataset'
      && node.implementation === 'application-provider-selection')).toBe(true);
    expect(discoverApplicationLakehouseDatasets(graph)).toEqual([]);
  });

  it('materializes no query runtime for the profile selection', () => {
    expect(discoverApplicationLakehouseQueries(profiledApplication())).toEqual([]);
  });
});
