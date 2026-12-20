import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, test } from 'vitest';
import {
  type ApplicationRuntimeModelContract,
  applicationModelMigrationSql,
} from '../../archimancy/src/application-models.js';
import { frameworkMigrationSql } from '../src/application-migrations/script.js';

const compilerSrc = resolve(import.meta.dirname, '../src');

describe('startup retry backoff, command admission partial index, and PreferClose routing', () => {
  test('emits and applies the archimancy_command_admissions partial index for legacy intent_key IS NULL lookups', async () => {
    const frameworkSql = frameworkMigrationSql([]);
    expect(frameworkSql).toContain(
      'CREATE INDEX IF NOT EXISTS archimancy_command_admissions_legacy_intent_null ON archimancy_command_admissions (binding_id, scope) WHERE intent_key IS NULL;',
    );

    const model: ApplicationRuntimeModelContract = {
      name: 'NeutralItem',
      tableName: 'neutral_items',
      provider: 'postgres',
      database: 'neutral',
      clusterName: 'neutral',
      secretName: 'neutral',
      secretKey: 'uri',
      connectionEnvName: 'UNUSED_DB',
      constraints: [],
      indexes: [],
      retention: { mode: 'retain' },
    };
    const modelSql = applicationModelMigrationSql(model);
    expect(modelSql).toContain(
      'CREATE INDEX IF NOT EXISTS archimancy_command_admissions_legacy_intent_null ON archimancy_command_admissions (binding_id, scope) WHERE intent_key IS NULL;',
    );

    const engine = new PGlite();
    try {
      await engine.exec(modelSql);
      const indexes = (await engine.query<{ indexname: string; indexdef: string }>(
        "SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'archimancy_command_admissions' AND indexname = 'archimancy_command_admissions_legacy_intent_null'",
      )).rows;
      expect(indexes).toHaveLength(1);
      expect(indexes[0]?.indexdef).toContain('WHERE (intent_key IS NULL)');
    } finally {
      await engine.close();
    }
  }, 30_000);

  test('startup dependency loops cap exponential backoff at 60_000 ms across HTTP, agents, processors, and MCP', () => {
    const httpSource = readFileSync(resolve(compilerSrc, 'application-http/index.ts'), 'utf8');
    expect(httpSource).toContain('let delayMs = 1_000;');
    expect(httpSource).toContain('delayMs = Math.min(60_000, delayMs * 2);');
    expect(httpSource).not.toContain('setTimeout(resolveRetry, 2_000)');

    const agentsSource = readFileSync(resolve(compilerSrc, 'application-agents/index.ts'), 'utf8');
    expect(agentsSource).toContain('delayMs = Math.min(60_000, delayMs * 2);');

    const processorsSource = readFileSync(resolve(compilerSrc, 'application-processors/index.ts'), 'utf8');
    expect(processorsSource).toContain('delayMs = Math.min(60_000, delayMs * 2);');

    const mcpSource = readFileSync(resolve(compilerSrc, 'application-mcp/emitter.ts'), 'utf8');
    expect(mcpSource).toContain('failureDelayMs = Math.min(60_000, failureDelayMs * 2);');
    expect(mcpSource).not.toContain('setInterval(checkReady, 5000)');
  });

  test('generated Kubernetes Services use Kubernetes 1.31-1.35 compatible PreferClose trafficDistribution', () => {
    for (const relPath of [
      'application-host/index.ts',
      'application-jobs/index.ts',
      'application-reactive/index.ts',
      'application-agents/index.ts',
      'application-mcp/emitter.ts',
      'application-http/index.ts',
      'application-workflows/resources.ts',
    ]) {
      const source = readFileSync(resolve(compilerSrc, relPath), 'utf8');
      expect(source).toContain("trafficDistribution: 'PreferClose'");
      expect(source).not.toContain("trafficDistribution: 'PreferSameZone'");
    }
  });
});
