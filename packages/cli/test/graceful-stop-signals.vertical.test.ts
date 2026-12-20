import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { installGracefulStopSignals, type StopSignal } from '../src/graceful-stop-signals.js';

function harness() {
  const target = new EventEmitter();
  let clock = 0;
  const stops: StopSignal[] = [];
  const forced: StopSignal[] = [];
  const signals = installGracefulStopSignals({
    target,
    now: () => clock,
    stop: signal => stops.push(signal),
    forceExit: signal => forced.push(signal),
  });
  return { target, stops, forced, signals, advance: (ms: number) => { clock += ms; } };
}

describe('graceful stop signals', () => {
  // A package runner forwards the terminal's interrupt to a process that already received it from the
  // terminal, so one Ctrl-C arrives twice. Neither delivery may reach Node's default handler, which exits
  // at once and leaves the command's child processes running.
  it('keeps handling a repeated interrupt until shutdown is released', () => {
    const { target, stops, forced, signals, advance } = harness();
    target.emit('SIGINT');
    advance(5);
    expect(target.listenerCount('SIGINT')).toBeGreaterThan(0);
    target.emit('SIGINT');
    expect(stops).toEqual(['SIGINT']);
    expect(forced).toEqual([]);
    expect(target.listenerCount('SIGINT')).toBeGreaterThan(0);
    expect(target.listenerCount('SIGTERM')).toBeGreaterThan(0);
    signals.release();
    expect(target.listenerCount('SIGINT')).toBe(0);
    expect(target.listenerCount('SIGTERM')).toBe(0);
  });

  it('treats a later, separate signal as a request to leave without the graceful stop', () => {
    const { target, stops, forced, signals, advance } = harness();
    target.emit('SIGTERM');
    advance(5_000);
    target.emit('SIGINT');
    expect(stops).toEqual(['SIGTERM']);
    expect(forced).toEqual(['SIGINT']);
    signals.release();
  });
});
