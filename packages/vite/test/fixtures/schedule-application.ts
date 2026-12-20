import { app as createApp, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

export const app = createApp('vite-schedule-fixture');
app.profile('local', profile => profile.provide(WorkflowGateway.named('private'), WorkflowGateway.local()));

export const RebuildTenant = app.workflow(
  'tenant.rebuild.v1',
  {
    input: type({ tenantId: 'string' }),
    output: type({ tenantId: 'string', rebuilt: 'boolean' }),
  },
  async ({ tenantId }) => ({ tenantId, rebuilt: true }),
);
