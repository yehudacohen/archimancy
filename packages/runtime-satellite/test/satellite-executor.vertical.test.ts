// The satellite executor's stop: every unit once, even when one fails to stop.
import { describe, expect, test } from 'vitest';
import { createSatelliteExecutor, type SatelliteWorkUnit } from '../src/executor.js';

function units(failing: string) {
  const stopped: string[] = [];
  const list: SatelliteWorkUnit[] = ['first', 'second', 'third'].map(name => ({
    name,
    async tick() { return { active: false }; },
    async stop() {
      stopped.push(name);
      if (name === failing) throw new Error(`${name} failed to stop`);
    },
  }));
  return { list, stopped };
}

describe('the satellite executor', () => {
  test('stops every unit once, started or not, even when one throws', async () => {
    const { list, stopped } = units('second');
    const executor = createSatelliteExecutor({ units: list });
    await executor.runUntilIdle();
    await expect(executor.stop()).rejects.toThrow('second failed to stop');
    expect(stopped).toEqual(['third', 'second', 'first']);
    // A second stop (the runtime's close after a direct stop) stops nothing again.
    await executor.stop();
    expect(stopped).toEqual(['third', 'second', 'first']);
  });

  test('a started loop stops, then its units; failures go to onError', async () => {
    const { list, stopped } = units('third');
    const errors: string[] = [];
    const executor = createSatelliteExecutor({ units: list, idle: { minMs: 1, maxMs: 5 }, onError: unit => errors.push(unit) });
    await executor.start();
    await executor.stop();
    expect(stopped).toEqual(['third', 'second', 'first']);
    expect(errors).toEqual(['third']);
  });
});
