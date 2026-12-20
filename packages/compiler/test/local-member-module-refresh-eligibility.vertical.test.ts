// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as deploymentCompiler from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { localQueryMemberOutput, withLocalQueryMemberEmission } from '../src/application-reactive/local-query-members.js';
import { observeLocalRuntimeModuleGraphLocation } from '../src/local-runtime-module-location.js';

// Run before every package handoff: a real emitted member program for a Local
// profile that selects both member replacement and member updates must stay
// eligible for query-body refresh and carry no provider or receiver code.
it('emits a refresh-eligible member program with no member replacement machinery', async () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { additionalQuery: true });
  // Neither package exists: the program must never import a selected provider.
  const memberReplacement = { specifier: '@neutral/worker/member-slot', export: 'memberSlotProvider' };
  const memberUpdate = { specifier: '@neutral/worker/member-update', export: 'memberUpdateResource' };
  const plan = { ...input.plan, profile: { ...input.plan.profile, memberReplacement, memberUpdate } };
  const selected = deploymentCompiler.applicationImplementationGraphSelection(input.authoredGraph, input.plan,
    { materializeRuntimeConnections: true });
  const graph = selected.graph;
  for (const query of graph.nodes.filter(node => node.kind === 'query')) {
    Object.assign(query, { handlerSource: 'async () => []' });
    Reflect.deleteProperty(query, 'handlerDependencies');
    Reflect.deleteProperty(query, 'handlerUnresolved');
  }
  captureDiscoveredApplicationProfileAuthority(input.authoredGraph);
  const bindings = selected.bindings.map(binding => {
    const implementation = input.plan.implementations.find(value => value.id === binding.implementationId);
    if (!implementation) throw new Error('NEUTRAL_IMPLEMENTATION_REQUIRED');
    return { ...binding, profileDigest: input.plan.profile.digest, configurationDigest: implementation.identity.configurationDigest };
  });
  expect(inheritSelectedApplicationAssemblyProfileAuthority(input.authoredGraph, graph, 'local', ['local'], bindings, plan)).toBe(true);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-member-refresh-')));
  try {
    const [artifact] = await withLocalQueryMemberEmission(() => emitGeneratedApplicationReactive({
      graph, entrypoint: import.meta.filename, outDir: root, executionTarget: 'local' }));
    if (!artifact) throw new Error('NEUTRAL_GATEWAY_REQUIRED');
    const directory = dirname(artifact.sourcePath);
    const members = join(directory, localQueryMemberOutput);
    const program = await readFile(members, 'utf8');
    for (const machinery of ['@neutral/worker', 'memberSlotProvider', 'fd:3', 'receiveLocalCallback', 'data:text/javascript']) {
      expect(program).not.toContain(machinery);
    }
    // The location analysis the Local refresh selection uses for this artifact set.
    const refusals: unknown[] = [];
    const modules = await Promise.all([artifact.sourcePath, members].map(async path => ({ path, source: await readFile(path, 'utf8') })));
    expect(observeLocalRuntimeModuleGraphLocation(dirname(directory), modules, false, refusal => refusals.push(refusal)))
      .toEqual({ independent: true });
    expect(refusals).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
