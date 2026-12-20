// Keeps the page honest: counts the deployable units the compiler derives from this program, and what the
// production layout changes.
import { applicationGraphFor } from '@archimancy/archimancy';
import { applicationGraphWithLayout, applicationLayoutGroups } from '@archimancy/core/layout';
import { expect, it } from 'vitest';
import { composition, environments } from './application';

const graph = applicationGraphFor(composition);
if (!graph) throw new Error('Expected an application graph.');
const units = (source: typeof graph, kind: string) => source.nodes.filter(node => node.kind === kind);

it('runs two routes on one server, both modules on one command processor and two workflows in one worker group', () => {
  const servers = graph.nodes.flatMap(node => node.kind === 'server' ? [node] : []);
  expect(servers.map(server => [server.name, server.routes.map(route => route.id)])).toEqual([['api', ['open-ticket', 'add-message']]]);

  const processors = graph.nodes.flatMap(node => node.kind === 'processor' ? [node] : []);
  expect(processors.map(processor => processor.name)).toEqual(['support-commands']);
  // Commands from both modules: inclusion is not a deployment boundary.
  expect(processors[0]?.handlers.map(handler => handler.nodeId)).toEqual(expect.arrayContaining([
    'command-handler.ticket-models.ticket.create.v1', 'command-handler.message-models.message.create.v1']));

  const workers = graph.nodes.flatMap(node => node.kind === 'workflowWorker' ? [node] : []);
  expect(workers).toHaveLength(1);
  expect(workers[0]?.handlers.map(handler => handler.nodeId).sort()).toEqual([
    'workflow-handler.messages.summarize.v1', 'workflow-handler.tickets.triage.v1']);

  // Without a group, each stream processor is its own unit.
  const streams = graph.nodes.flatMap(node => node.kind === 'streamProcessor' ? [node] : []);
  expect(streams.map(stream => [stream.name, stream.processorGroup]).sort()).toEqual([
    ['count-customer-replies-create', undefined], ['summarize-new-message-create', undefined], ['triage-new-ticket-create', undefined]]);
});

it('selects the production layout in profiles, not in source', () => {
  const profiles = environments.environments;
  expect(profiles.local?.profile.plan().profile.layout).toBeUndefined();
  const layout = profiles.local?.variants?.['local-production']?.profile.plan().profile.layout;
  expect(layout).toBeDefined();
  expect(profiles.production?.profile.plan().profile.layout).toEqual(layout);

  const placed = applicationGraphWithLayout(graph, layout);
  // Three stream processors become two processes; everything the layout does not mention keeps its placement.
  expect(applicationLayoutGroups(placed).map(group => [group.group, group.members, group.reason ?? 'base'])).toEqual([
    ['reactions', ['count-customer-replies-create', 'triage-new-ticket-create'], 'base'],
    ['summaries', ['summarize-new-message-create'], 'load'],
  ]);
  for (const kind of ['server', 'processor', 'workflowWorker']) expect(units(placed, kind)).toEqual(units(graph, kind));
});

it('refuses a second group of a kind that gives no reason', () => {
  expect(() => applicationGraphWithLayout(graph, { streams: [
    { name: 'reactions', members: [{ database: 'support' }] },
    { name: 'summaries', members: ['summarize-new-message-create'] },
  ] })).toThrow(/^LAYOUT_SPLIT_REASON_REQUIRED/u);
});
