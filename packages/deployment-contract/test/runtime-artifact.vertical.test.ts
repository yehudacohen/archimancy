// typecast-file-boundary: Runtime-artifact tests deliberately reconstruct partial persisted records to prove the public validator rejects invalid state.
import { describe, expect, it } from 'vitest';
import { applicationFrameworkCredentialEnvironmentIsValid, applicationRuntimeEndpointEnvironmentName, applicationRuntimeSecretRequestKeyEnvironmentName, applicationRuntimeSecretRequestKeyOf, validateApplicationRuntimeArtifact } from '../src/runtime-artifact.js';

describe('application runtime artifact credentials', () => {
  const base = {
    nodeId: 'agent.assistant',
    name: 'assistant',
    role: 'agent' as const,
    source: '/workspace/agent.mjs',
    digest: `sha256:${'a'.repeat(64)}` as const,
  };

  it('rejects ambiguous workflow caller ownership', () => {
    const caller = { nodeId: 'server.orders', identity: 'system:serviceaccount:default:orders' };
    expect(validateApplicationRuntimeArtifact({ ...base, role: 'workflow', workflowGateway: { endpoint: 'http://workflow:8081', namespace: 'default', callers: [caller] } })).toEqual([]);
    expect(validateApplicationRuntimeArtifact({ ...base, role: 'workflow', workflowGateway: { endpoint: 'http://workflow:8081', namespace: 'default', callers: [caller, caller] } })).toContain('workflow gateway callers must have unique non-empty workload and caller identities');
  });

  it('admits exact closed credential dependencies', () => {
    expect(validateApplicationRuntimeArtifact({
      ...base,
      frameworkCredentials: [
        { kind: 'agent-query-context', environmentName: 'ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET' },
        { kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' },
      ],
    })).toEqual([]);
  });

  it('preserves compiler-authored readiness but rejects invalid ports and foreign paths', () => {
    expect(validateApplicationRuntimeArtifact({ ...base, readiness: { path: '/ready', port: 8080 } })).toEqual([]);
    for (const port of [0, 65536, 1.5]) {
      expect(validateApplicationRuntimeArtifact({ ...base, readiness: { path: '/ready', port } }))
        .toContain('readiness requires an exact HTTP path and valid workload port');
    }
    for (const path of ['//foreign/ready', '/ready?credential=inert', '/${schema.spec.path}']) {
      expect(validateApplicationRuntimeArtifact({ ...base, readiness: { path, port: 8080 } }))
        .toContain('readiness requires an exact HTTP path and valid workload port');
    }
  });

  it('rejects unknown kinds, invalid names, and duplicate projections', () => {
    expect(validateApplicationRuntimeArtifact({
      ...base,
      frameworkCredentials: [
        { kind: 'ambient-root' as never, environmentName: 'AWS_SECRET_ACCESS_KEY' },
        { kind: 'context', environmentName: 'not-valid!' },
        { kind: 'cursor', environmentName: 'not-valid!' },
      ],
    })).toEqual(expect.arrayContaining([
      expect.stringContaining('unsupported'),
      expect.stringContaining('invalid environment name'),
      expect.stringContaining('repeated'),
    ]));
  });
});
// typecast-file-boundary: Runtime-artifact tests deliberately reconstruct partial persisted records to prove the public validator rejects invalid state.


it('accepts a declared workflow signal slot and rejects role guessing or malformed names', () => {
  const base = { nodeId: 'workflow.neutral', name: 'neutral', role: 'workflow' as const, source: '/private/inert/worker.mjs', digest: `sha256:${'a'.repeat(64)}` as const };
  expect(validateApplicationRuntimeArtifact({ ...base, signalDatabaseConnectionEnvName: 'NEUTRAL_DATABASE_URL' })).toEqual([]);
  expect(validateApplicationRuntimeArtifact({ ...base, role: 'http', signalDatabaseConnectionEnvName: 'NEUTRAL_DATABASE_URL' }))
    .toContain('signal database slot requires a workflow artifact and an exact environment name');
  for (const value of ['', 'wrong-name', 'PRIVATE\nURL']) expect(validateApplicationRuntimeArtifact({ ...base, signalDatabaseConnectionEnvName: value }))
    .toContain('signal database slot requires a workflow artifact and an exact environment name');
});

it('validates closed runtime endpoint phases without changing omitted startup compatibility', () => {
  const base = { nodeId: 'workflow.neutral', name: 'neutral', role: 'workflow' as const, source: '/private/inert/worker.mjs', digest: `sha256:${'a'.repeat(64)}` as const };
  const endpoint = { nodeId: 'provider.host', environmentName: applicationRuntimeEndpointEnvironmentName('provider.host') };
  for (const requiredAt of [undefined, 'startup', 'invocation'] as const) {
    expect(validateApplicationRuntimeArtifact({ ...base, runtimeEndpoints: [{ ...endpoint, ...(requiredAt ? { requiredAt } : {}) }] })).toEqual([]);
  }
  expect(validateApplicationRuntimeArtifact({ ...base, runtimeEndpoints: [{ ...endpoint, requiredAt: 'later' as never }] }))
    .toContain('runtime endpoint requiredAt must be startup or invocation');
});

describe('runtime secret request key credentials', () => {
  it('names one writer and one custodian key per secret and maps them back', () => {
    expect(applicationRuntimeSecretRequestKeyEnvironmentName('signing-key', 'writer')).toBe('ARCHIMANCY_RUNTIME_SECRET_SIGNING_KEY_WRITER_KEY');
    expect(applicationRuntimeSecretRequestKeyOf('ARCHIMANCY_RUNTIME_SECRET_SIGNING_KEY_CUSTODIAN_KEY'))
      .toEqual({ secret: 'signing-key', kind: 'runtime-secret-custodian' });
    expect(applicationRuntimeSecretRequestKeyOf('ARCHIMANCY_RUNTIME_SECRET_SIGNING_KEY_DATABASE_URL')).toBeUndefined();
    expect(applicationFrameworkCredentialEnvironmentIsValid({ kind: 'runtime-secret-writer', environmentName: 'ARCHIMANCY_RUNTIME_SECRET_SIGNING_KEY_WRITER_KEY' })).toBe(true);
    expect(applicationFrameworkCredentialEnvironmentIsValid({ kind: 'runtime-secret-writer', environmentName: 'ARCHIMANCY_RUNTIME_SECRET_SIGNING_KEY_CUSTODIAN_KEY' })).toBe(false);
    expect(applicationFrameworkCredentialEnvironmentIsValid({ kind: 'runtime-secret-custodian', environmentName: 'ARCHIMANCY_CONTEXT_SECRET' })).toBe(false);
  });
});
