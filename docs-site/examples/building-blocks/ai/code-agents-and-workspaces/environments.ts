import {
  createDeterministicAgentHarnessProvider,
  createLocalCodeWorkspaceProvider,
  createLocalProcessRunnerProvider,
  createLocalSourceRepositoryProvider,
} from '@archimancy/code-agent';
import { createHttpCodeAgentProviders } from '@archimancy/code-agent/http';
import {
  application,
  TemplateHarness,
  TemplateProcesses,
  TemplateSource,
  TemplateWorkspace,
} from './app.js';

// Local: workspaces are folders under one root, one per repository id. The deterministic harness
// completes every run without calling a model, so you can wire up and test the flow first.
const root = process.env.CODE_WORKSPACE_ROOT ?? '.archimancy/code-workspaces';

// Cluster: all four capabilities are served by a provider service you deploy. The bearer token
// comes from a Kubernetes Secret and never appears in the plan.
const remote = createHttpCodeAgentProviders({
  endpoint: 'http://code-agent-providers.support-inbox.svc:8080',
  authorizationSecret: {
    secret: { apiVersion: 'v1', kind: 'Secret', name: 'code-agent-providers', namespace: 'support-inbox' },
    key: 'token',
  },
});

const profile = application.profile(application.installation.spec, 'profile');
profile.provide(TemplateHarness)
  .local(() => createDeterministicAgentHarnessProvider())
  .cluster(() => remote.harness)
  .exhaustive();
profile.provide(TemplateWorkspace)
  .local(() => createLocalCodeWorkspaceProvider({ root }))
  .cluster(() => remote.workspace)
  .exhaustive();
profile.provide(TemplateSource)
  .local(() => createLocalSourceRepositoryProvider({ root }))
  .cluster(() => remote.repository)
  .exhaustive();
profile.provide(TemplateProcesses)
  .local(() => createLocalProcessRunnerProvider({ root, allow: ['node'] }))
  .cluster(() => remote.process)
  .exhaustive();
