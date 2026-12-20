import { describe, expect, it } from 'vitest';
import { startLocalDockerContainer } from '../src/local-docker-start.js';
const id = 'a'.repeat(64);
// typecast: Preserve readonly command arguments and paired failure-case tuple types.
const args = ['run', '--detach', '--name', 'owned', '--publish', '127.0.0.1:53000:80', 'nginx'] as const;
const bindFailure = { Status: 'created', Running: false, StartedAt: '0001-01-01T00:00:00Z', Error: 'failed to bind host port for 127.0.0.1:53000: address already in use' };

describe('local Docker start boundary', () => {
  it('holds reservations during creation and retries the same never-started container after a bind failure', async () => {
    let released = false; let starts = 0; let creates = 0;
    const seen: string[][] = [];
    const result = await startLocalDockerContainer(args, '.', async () => { released = true; }, {
      async command(_command, argv) {
        seen.push([...argv]);
        if (argv[0] === 'create') { creates++; expect(released).toBe(false); return id; }
        if (argv[0] === 'start') { expect(released).toBe(true); expect(argv[1]).toBe(id); if (++starts === 1) throw new Error('Safe command failure'); return id; }
        return JSON.stringify(bindFailure);
      }, wait: async () => {},
    });
    expect(result).toBe(id); expect(creates).toBe(1); expect(starts).toBe(2);
    expect(seen[0]).toEqual(['create', ...args.slice(2)]);
  });

  // typecast: Preserve readonly command arguments and paired failure-case tuple types.
  for (const [name, state] of [
    ['executed entrypoint', { ...bindFailure, Status: 'exited', StartedAt: '2026-09-06T00:00:00Z' }],
    ['unrelated failure', { ...bindFailure, Error: 'invalid mount configuration' }],
    ['unknown state', {}],
  ] as const) {
    it(`does not retry ${name}`, async () => {
      let starts = 0;
      await expect(startLocalDockerContainer(args, '.', async () => {}, {
        async command(_command, argv) {
          if (argv[0] === 'create') return id;
          if (argv[0] === 'start') { starts++; throw new Error('Safe command failure'); }
          return JSON.stringify(state);
        },
      })).rejects.toThrow('Safe command failure');
      expect(starts).toBe(1);
    });
  }

  it('fails a persistent bind conflict at the deadline without changing ports', async () => {
    let starts = 0;
    await expect(startLocalDockerContainer(args, '.', async () => {}, {
      timeoutMs: 0,
      async command(_command, argv) {
        if (argv[0] === 'create') return id;
        if (argv[0] === 'start') { starts++; throw new Error('Safe command failure'); }
        return JSON.stringify(bindFailure);
      },
    })).rejects.toThrow('Safe command failure');
    expect(starts).toBe(1);
  });
});
