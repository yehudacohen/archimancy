import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { defaultProcessorControlDirectory, processorCredentialedStreamEnvironment } from '../src/application-processors/index.js';

const execFileAsync = promisify(execFile);

describe('generated processor control-file isolation', () => {
  it('derives distinct defaults from application and processor identity', () => {
    expect(defaultProcessorControlDirectory('application-a', 'processor')).not.toBe(defaultProcessorControlDirectory('application-b', 'processor'));
    expect(defaultProcessorControlDirectory('application-a', 'processor-a')).not.toBe(defaultProcessorControlDirectory('application-a', 'processor-b'));
    expect(defaultProcessorControlDirectory('application-a', 'processor')).toBe(defaultProcessorControlDirectory('application-a', 'processor'));
  });

  it('gives a credentialed processor the replica count to create its stream with', () => {
    expect(processorCredentialedStreamEnvironment({ streamReplicas: 3 })).toEqual([{ name: 'ARCHIMANCY_NATS_STREAM_REPLICAS', value: '3' }]);
  });

  it('keeps concurrent heartbeat/readiness files independent across cleanup and restart', async () => {
    const root = await mkdtemp('/tmp/archimancy-processor-controls-');
    const first = join(root, 'processor-a');
    const second = join(root, 'processor-b');
    const firstHeartbeat = join(first, 'heartbeat');
    const secondHeartbeat = join(second, 'heartbeat');
    const secondReady = join(second, 'ready');
    try {
      const runtime = `
        import { mkdir, rm, writeFile } from 'node:fs/promises';
        const dir = process.env.ARCHIMANCY_PROCESSOR_CONTROL_DIR;
        if (!dir || !dir.startsWith('/tmp/')) throw new Error('invalid control directory');
        const heartbeat = dir + '/heartbeat';
        const ready = dir + '/ready';
        await mkdir(dir, { recursive: true });
        await writeFile(heartbeat, process.env.PROCESSOR_ID + '-heartbeat');
        await writeFile(ready, 'ready\\n');
        await new Promise((resolve) => setTimeout(resolve, 100));
        await rm(ready, { force: true });
        await rm(heartbeat, { force: true });
      `;
      const firstRun = execFileAsync(process.execPath, ['--input-type=module', '--eval', runtime], { env: { ...process.env, ARCHIMANCY_PROCESSOR_CONTROL_DIR: first, PROCESSOR_ID: 'a' } });
      const secondRun = execFileAsync(process.execPath, ['--input-type=module', '--eval', runtime], { env: { ...process.env, ARCHIMANCY_PROCESSOR_CONTROL_DIR: second, PROCESSOR_ID: 'b' } });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await stat(firstHeartbeat).then(() => true)).toBe(true);
      expect(await stat(secondHeartbeat).then(() => true)).toBe(true);
      await rm(first, { recursive: true, force: true });
      await expect(stat(secondReady)).resolves.toBeDefined();
      await expect(stat(secondHeartbeat)).resolves.toBeDefined();
      await Promise.all([firstRun, secondRun]);
      await rm(second, { recursive: true, force: true });
      await expect(stat(secondHeartbeat)).rejects.toMatchObject({ code: 'ENOENT' });
      await mkdir(second, { recursive: true });
      await writeFile(secondHeartbeat, 'b-restarted');
      await expect(stat(secondHeartbeat)).resolves.toBeDefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
