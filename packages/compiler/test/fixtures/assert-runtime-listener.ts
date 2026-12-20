import { runInNewContext } from 'node:vm';
import { expect, vi } from 'vitest';

/** Execute the emitted binding, including validation, without initializing providers. */
export function assertRuntimeListener(source: string, environmentKey: string, defaultPort: number): void {
  const binding = source.match(/const applicationListenPort = [\s\S]*?server\.listen\(applicationListenPort, '0\.0\.0\.0'\);/)?.[0];
  if (!binding) throw new Error('Missing generated runtime listener binding.');
  const listen = vi.fn(), once = vi.fn();
  const execute = (env: Record<string, string>) => runInNewContext(binding, {
    process: { env }, server: { listen, once }, contract: { deployment: { port: defaultPort } },
  });
  execute({});
  expect(listen).toHaveBeenLastCalledWith(defaultPort, '0.0.0.0');
  expect(once).toHaveBeenCalledWith('listening', expect.any(Function));
  execute({ [environmentKey]: '49251', PORT: '49252' });
  expect(listen).toHaveBeenLastCalledWith(49251, '0.0.0.0');
  for (const invalid of ['', '0', '-1', '65536', 'NaN', '49251.5', 'named-socket']) {
    listen.mockClear();
    expect(() => execute({ [environmentKey]: invalid })).toThrow(`Invalid ${environmentKey}`);
    expect(listen).not.toHaveBeenCalled();
  }
}

/**
 * Execute the emitted probe binding of a worker whose `/live` and `/ready`
 * are answered off its own event loop, and check the port it binds and the
 * readiness it reports.
 */
export function assertEventLoopHealthProbeListener(source: string, environmentKey: string, defaultPort: number): void {
  const binding = source.match(/const applicationListenPort = [\s\S]*?const server = startApplicationEventLoopHealthProbe\(.*\nserver\.listening\.then\(.*/)?.[0];
  if (!binding) throw new Error('Missing generated event-loop health probe binding.');
  const start = vi.fn((_options: { readonly port: number; readonly host: string; readonly ready: () => boolean }) => ({ listening: new Promise(() => {}) }));
  const execute = (env: Record<string, string>, state = { ready: false, stopping: false }) => runInNewContext(binding, {
    process: { env, nextTick: () => {} }, startApplicationEventLoopHealthProbe: start, globalThis: {}, Symbol, ...state,
  });
  execute({});
  expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ port: defaultPort, host: '0.0.0.0' }));
  expect(start.mock.lastCall?.[0].ready()).toBe(false);
  execute({ [environmentKey]: '49251' }, { ready: true, stopping: false });
  expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ port: 49251 }));
  expect(start.mock.lastCall?.[0].ready()).toBe(true);
  execute({}, { ready: true, stopping: true });
  expect(start.mock.lastCall?.[0].ready()).toBe(false);
  for (const invalid of ['', '0', '-1', '65536', 'NaN', '49251.5', 'named-socket']) {
    start.mockClear();
    expect(() => execute({ [environmentKey]: invalid })).toThrow(`Invalid ${environmentKey}`);
    expect(start).not.toHaveBeenCalled();
  }
}
