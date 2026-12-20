// Prints the application graph of the Quickstart program: every node, then every edge.
import { applicationGraphFor } from '@archimancy/archimancy';
import { composition } from '../../start-here/quickstart/application';

const graph = applicationGraphFor(composition);
for (const node of graph?.nodes ?? []) console.log(node.kind.padEnd(15), node.name);
for (const edge of graph?.edges ?? []) console.log(edge.from.nodeId, edge.relationship, edge.to.nodeId);
