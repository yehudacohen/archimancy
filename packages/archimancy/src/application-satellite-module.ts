// typecast-file-boundary: a satellite module's setup gets the including satellite, which the include passes as the ordinary builder.
import { type ApplicationModuleOptions, module } from './application-modules.js';
import { type ApplicationSatellite, ApplicationSatelliteError, isApplicationSatellite } from './application-satellite.js';

/**
 * Satellite modules (design 01, 3.7): a package that adds models,
 * operations, processors and pulled subscriptions to any satellite whose hub
 * offers what it needs. The module is written against `THub`, the hub members
 * it reaches; the satellite that includes it passes its own hub, so a hub
 * that lacks a member fails the satellite's type check, and the satellite
 * build reads the module's hub uses into the release's grant like the
 * satellite's own.
 *
 * `requires` names the hub modules the hub must include (by module name, as
 * string literals the satellite build reads); the hub's build refuses a
 * release whose hub doesn't include them.
 */
export interface ApplicationSatelliteModuleRequirements {
  readonly requires?: readonly string[];
}

export const satelliteModule = Object.freeze({
  /**
   * Declares a satellite module against the hub members `THub`. Returns
   * `module(name, options, setup)` whose setup gets the including satellite
   * (`sat.hub`, `sat.me()`, `sat.model`, `sat.events`, ...).
   */
  forHub<THub extends object>(requirements: ApplicationSatelliteModuleRequirements = {}) {
    for (const name of requirements.requires ?? []) {
      if (typeof name !== 'string' || !name.trim()) throw new ApplicationSatelliteError('SATELLITE_INVALID', 'satelliteModule requires names hub modules by their module name.');
    }
    return <const TResult extends Readonly<Record<string, unknown>>, const TSchema extends Readonly<Record<string, unknown>> = Readonly<Record<never, never>>>(
      name: string,
      options: ApplicationModuleOptions<TSchema>,
      setup: (satellite: ApplicationSatellite<THub>) => TResult,
    ) => {
      return module(name, options, (application) => {
        if (!isApplicationSatellite(application)) {
          throw new ApplicationSatelliteError('SATELLITE_INVALID', `satellite module ${name} can be included only by a satellite(...), not by a hub or plain application.`);
        }
        return setup(application as unknown as ApplicationSatellite<THub>);
      });
    };
  },
});
