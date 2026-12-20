// typecast-file-boundary: existing neutral erased graph data is shared by pure publication regressions.
import type { ApplicationGraph } from '@archimancy/core';

export function publicSurfaceAuthorityGraph(): ApplicationGraph {
  return {
    apiVersion: 'archimancy.appGraph/v1alpha1',
    kind: 'ApplicationGraph',
    metadata: { name: 'agentic-start', namespace: 'agentic-start-system' },
    nodes: [
      {
        id: 'provider.identity',
        kind: 'provider',
        name: 'identity',
        stability: 'stable',
        interface: 'IdentityProvider',
        implementation: 'identity',
        config: {
          identity: {
            authenticationSource:
              'async () => ({ principal: { id: "user" }, trustedContext: {}, authorizationVersion: "v1" })',
          },
        },
      },
      {
        id: 'model.Workspace',
        kind: 'model',
        name: 'Workspace',
        stability: 'stable',
          common: {
          operations: [
            {
              name: 'create',
              operation: 'create',
              transport: 'command',
              publicId: 'Workspace.create',
              authorization: 'application-defined',
              authority: {
                classification: 'assigned',
                permissionIds: ['permission:workspace:create'],
                grantable: false,
                delegable: false,
                scope: { kind: 'all' },
              },
            },
            {
              name: 'delete',
              operation: 'delete',
              transport: 'command',
              publicId: 'Workspace.delete',
              authorization: 'application-defined',
              authority: {
                classification: 'unclassified',
                permissionIds: [],
                grantable: false,
                delegable: false,
                scope: { kind: 'all' },
              },
            },
          ],
        },
      },
      {
        id: 'command.Workspace.create',
        kind: 'command',
        name: 'Workspace.create',
        stability: 'stable',
      },
      {
        id: 'command-handler.Workspace.create',
        kind: 'commandHandler',
        name: 'Workspace.create',
        stability: 'stable',
        model: { nodeId: 'model.Workspace' },
        command: { nodeId: 'command.Workspace.create' },
      },
      {
        id: 'query.Workspace.list',
        kind: 'query',
        name: 'Workspace.list',
        publicId: 'Workspace.list',
        version: 'v1',
        stability: 'stable',
        modelOperation: {
          model: { nodeId: 'model.Workspace' },
          name: 'list',
          kind: 'view',
        },
      },
    ],
    edges: [],
    providerRequirements: [],
    providerBindings: [],
    compatibility: {
      stablePublicApis: [],
      documentedInternalContracts: [],
      experimentalSurfaces: [],
      postV3Surfaces: [],
      labels: [],
    },
  } as unknown as ApplicationGraph;
}
