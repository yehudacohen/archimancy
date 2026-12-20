import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveDeleteCommand, resolveDeployState, resolveStatusCommand } from '../src/cli-implementation.js';

describe('shared state selection', () => {
  it('is local unless a bucket and prefix are chosen, by flag or package configuration', () => {
    expect(resolveDeployState({}, {})).toBeUndefined();
    expect(resolveDeployState({ stateBucket: 'b', statePrefix: 'alchemy-state/notes/prod', awsProfile: 'p', region: 'r', breakLock: 'mac:1' }, {}))
      .toEqual({ bucket: 'b', prefix: 'alchemy-state/notes/prod', awsProfile: 'p', region: 'r', breakLock: 'mac:1' });
    expect(resolveDeployState({}, { stateBucket: 'cfg', statePrefix: 'cfg/prefix' })).toEqual({ bucket: 'cfg', prefix: 'cfg/prefix' });
    expect(resolveDeployState({ stateBucket: 'flag' }, { stateBucket: 'cfg', statePrefix: 'cfg/prefix' })).toEqual({ bucket: 'flag', prefix: 'cfg/prefix' });
  });

  it('refuses half a location and a break-lock without shared state', () => {
    expect(() => resolveDeployState({ stateBucket: 'b' }, {})).toThrow(/STATE_LOCATION_INCOMPLETE/);
    expect(() => resolveDeployState({ statePrefix: 'p' }, {})).toThrow(/STATE_LOCATION_INCOMPLETE/);
    expect(() => resolveDeployState({ breakLock: 'x' }, {})).toThrow(/STATE_BREAK_LOCK_WITHOUT_STATE/);
  });

  it('resolves shared state options on status and destroy commands from flags and package configuration', async () => {
    const project = await mkdtemp(join(tmpdir(), 'archimancy-state-selection-'));
    try {
      await writeFile(join(project, 'package.json'), JSON.stringify({
        name: 'neutral-state-cli',
        type: 'module',
        archimancy: {
          entrypoint: 'src/app.ts',
          context: 'example-cluster',
          stateBucket: 'cfg-bucket',
          statePrefix: 'products/notes/staging',
        },
      }));
      const io = { cwd: project, stdout: () => undefined, stderr: () => undefined };
      const status = await resolveStatusCommand(undefined, {
        awsProfile: 'ops',
        region: 'us-east-1',
        json: true,
      }, io);
      expect(status.options.state).toEqual({
        bucket: 'cfg-bucket',
        prefix: 'products/notes/staging',
        awsProfile: 'ops',
        region: 'us-east-1',
      });
      expect(status.options.json).toBe(true);

      const destroyed = await resolveDeleteCommand(undefined, {
        stateBucket: 'flag-bucket',
        statePrefix: 'products/notes/prod',
        awsProfile: 'ops',
        region: 'us-east-1',
        breakLock: 'mac:42',
      }, io);
      expect(destroyed.options.state).toEqual({
        bucket: 'flag-bucket',
        prefix: 'products/notes/prod',
        awsProfile: 'ops',
        region: 'us-east-1',
        breakLock: 'mac:42',
      });
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
});
