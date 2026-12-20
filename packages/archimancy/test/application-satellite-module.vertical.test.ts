import { app, type ApplicationRoleBinding, declareApplicationSatelliteReleases, module, satelliteModule } from '@archimancy/archimancy';
import { describe, expect, test } from 'vitest';

/** Satellite modules (design 01, 3.7): a package that any satellite of a suitable hub includes. */
describe('satellite modules', () => {
  const neutralPart = satelliteModule.forHub<{ readonly Ping: unknown }>({ requires: ['neutral-hub-part'] })('neutral-satellite-part', {}, () => ({ ready: true }));

  test('are included only by satellites, and name their required hub modules', () => {
    const plain = app('neutral-plain-host');
    expect(() => plain.include(neutralPart)).toThrow(/SATELLITE_INVALID: satellite module neutral-satellite-part can be included only by a satellite/u);
    expect(() => satelliteModule.forHub({ requires: [' '] })).toThrow(/SATELLITE_INVALID/u);
  });

  test('a hub that lacks a required module refuses the release; one that includes it declares the release', () => {
    const release = (role: ApplicationRoleBinding) => ({
      satellite: 'neutral-station', release: '1.0.0+neutral', role, scope: {}, calls: {}, pulls: {}, emits: [], requires: ['neutral-hub-part'],
    });

    const bare = app('neutral-bare-hub');
    const bareRole = bare.role('neutral-operator');
    expect(() => declareApplicationSatelliteReleases({ application: bare, role: bareRole }, [release(bareRole)]))
      .toThrow(/SATELLITE_MODULE_HUB_REQUIREMENT: satellite neutral-station includes a satellite module that needs hub module\(s\) neutral-hub-part/u);

    const equipped = app('neutral-equipped-hub');
    equipped.include(module('neutral-hub-part', {}, () => ({})));
    const equippedRole = equipped.role('neutral-operator');
    expect(declareApplicationSatelliteReleases({ application: equipped, role: equippedRole }, [release(equippedRole)]))
      .toEqual([expect.objectContaining({ satellite: 'neutral-station', grant: [] })]);

    // Defect #2: an unrelated role must never fall back to the only exported application.
    const foreign = app('neutral-foreign-hub');
    const foreignRole = foreign.role('neutral-operator');
    expect(() => declareApplicationSatelliteReleases({ application: equipped, role: foreignRole }, [release(foreignRole)]))
      .toThrow(/SATELLITE_HUB_NOT_FOUND/u);
  });
});
