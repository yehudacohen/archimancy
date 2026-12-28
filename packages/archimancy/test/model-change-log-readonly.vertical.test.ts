import { afterEach, describe, expect, test, vi } from 'vitest';
import { positionApplicationModelChanges } from '../src/model-change-log.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('positionApplicationModelChanges read-only standby safety', () => {
  test('skips the mutating positioner function when readOnly option or env is set', async () => {
    const queries: string[] = [];
    const execute = async (text: string) => {
      queries.push(text);
      return [{ frontier: '42' }];
    };
    expect(await positionApplicationModelChanges(execute, { readOnly: true })).toBe(42);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('archimancy_model_change_commit_frontier');
    expect(queries[0]).not.toMatch(/archimancy_position_model_changes|FOR UPDATE|UPDATE|INSERT/iu);

    queries.length = 0;
    vi.stubEnv('ARCHIMANCY_POSTGRES_READ_ONLY', 'true');
    expect(await positionApplicationModelChanges(execute)).toBe(42);
    expect(queries).toHaveLength(1);
    expect(queries[0]).not.toMatch(/archimancy_position_model_changes|FOR UPDATE|UPDATE|INSERT/iu);
  });

  test('falls back to reading the committed frontier when PostgreSQL rejects positioning with 25006', async () => {
    const queries: string[] = [];
    const execute = async (text: string) => {
      queries.push(text);
      if (text.includes('archimancy_position_model_changes')) {
        throw new Error('wrapper error', {
          cause: Object.assign(new Error('cannot execute UPDATE in a read-only transaction'), { code: '25006' }),
        });
      }
      return [{ frontier: '17' }];
    };
    expect(await positionApplicationModelChanges(execute)).toBe(17);
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain('archimancy_position_model_changes');
    expect(queries[1]).toContain('archimancy_model_change_commit_frontier');
  });

  test('rethrows non-read-only errors from the positioner', async () => {
    const execute = async () => {
      throw Object.assign(new Error('connection reset'), { code: '08006' });
    };
    await expect(positionApplicationModelChanges(execute)).rejects.toThrow('connection reset');
  });
});
