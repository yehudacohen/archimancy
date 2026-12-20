import { describe, expect, it } from 'vitest';
import { applicationFrameworkCredentialDependencies } from '../src/application-framework-credentials.js';

describe('generated application framework credential dependencies', () => {
  it('captures only referenced closed framework credentials in stable order', () => {
    expect(applicationFrameworkCredentialDependencies(`
      const operation = process.env.ARCHIMANCY_INTERNAL_OPERATION_SECRET;
      const query = requiredEnv('ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET');
      const unrelated = process.env.AWS_SECRET_ACCESS_KEY;
    `)).toEqual([
      { kind: 'agent-query-context', environmentName: 'ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET' },
      { kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' },
    ]);
  });

  it('retains a compiler-declared renamed cursor without opening arbitrary credential kinds', () => {
    expect(applicationFrameworkCredentialDependencies(
      `requiredEnv('ARCHIMANCY_LAKEHOUSE_CURSOR')`,
      { ARCHIMANCY_LAKEHOUSE_CURSOR: 'cursor' },
    )).toEqual([
      { kind: 'cursor', environmentName: 'ARCHIMANCY_LAKEHOUSE_CURSOR' },
    ]);
  });

  it('records each runtime secret request key the generated code reads, by secret and role', () => {
    expect(applicationFrameworkCredentialDependencies(
      "requiredEnv('ARCHIMANCY_RUNTIME_SECRET_SIGNING_KEY_WRITER_KEY'); process.env['ARCHIMANCY_RUNTIME_SECRET_OTHER_KEY_CUSTODIAN_KEY']",
    )).toEqual([
      { kind: 'runtime-secret-custodian', environmentName: 'ARCHIMANCY_RUNTIME_SECRET_OTHER_KEY_CUSTODIAN_KEY' },
      { kind: 'runtime-secret-writer', environmentName: 'ARCHIMANCY_RUNTIME_SECRET_SIGNING_KEY_WRITER_KEY' },
    ]);
    expect(applicationFrameworkCredentialDependencies("requiredEnv('ARCHIMANCY_RUNTIME_SECRET_SIGNING_KEY_DATABASE_URL')")).toEqual([]);
  });

  it('recognizes credential names split by a bundler line continuation', () => {
    expect(applicationFrameworkCredentialDependencies(
      "requiredEnv('ARCHIMANCY_CONTEXT_SECR\\\nET')",
    )).toEqual([
      { kind: 'context', environmentName: 'ARCHIMANCY_CONTEXT_SECRET' },
    ]);
  });

  it('rejects renamed credentials that could shadow ambient or sibling authorities', () => {
    expect(() => applicationFrameworkCredentialDependencies(
      `requiredEnv('AWS_SECRET_ACCESS_KEY')`,
      { AWS_SECRET_ACCESS_KEY: 'cursor' },
    )).toThrow(/unsafe environment name/u);
    expect(() => applicationFrameworkCredentialDependencies(
      `requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET')`,
      { ARCHIMANCY_INTERNAL_OPERATION_SECRET: 'cursor' },
    )).toThrow(/unsafe environment name/u);
  });
});
