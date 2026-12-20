import { config } from '@archimancy/archimancy';
import {
  localBrowserEngines,
  localBrowserProcessHost,
  localPublicBrowserEgress,
  unselectedBrowserBindings,
} from '@archimancy/browser-process';
import { defineEnvironments } from '@archimancy/runtimes';
import { defineAwsEksRuntime } from '@archimancy/runtimes/aws-eks';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application, ReproEgress, ReproEngines, ReproHost } from './app.js';

export const environments = defineEnvironments(application, {
  databases: ['support'],
  local: defineLocalRuntime({
    providers: profile => {
      // Plain local processes under this directory (a temporary one when unset).
      profile.provide(ReproHost, localBrowserProcessHost({ root: config.env.optional('REPRO_BROWSER_ROOT') }));
      // Pinned engine builds. An engine whose executable is unset is left out; Moli is tried before Chromium.
      profile.provide(ReproEngines, localBrowserEngines({
        moli: {
          executable: config.env.optional('MOLI_EXECUTABLE'),
          version: config.env.optional('MOLI_VERSION'),
          artifactDigest: config.env.optional('MOLI_SHA256'),
        },
        chromium: {
          executable: config.env.optional('CHROMIUM_EXECUTABLE'),
          version: config.env.optional('CHROMIUM_VERSION'),
          artifactDigest: config.env.optional('CHROMIUM_SHA256'),
        },
      }));
      // A loopback gateway that tunnels only to the hosts and ports each lease grants.
      profile.provide(ReproEgress, localPublicBrowserEgress({ ports: [443] }));
    },
  }),
  production: defineAwsEksRuntime({
    environment: 'prod',
    bindingsEnv: 'ARCHIMANCY_PLATFORM_BINDINGS',
    uses: { actorRuntime: 'rivet', eventLog: 'rivet', workflowEngine: 'rivet' },
    providers: profile => {
      // No browser in this environment: the program still deploys, and a lease is refused at connect.
      const none = unselectedBrowserBindings('no-cluster-browser');
      profile.provide(ReproHost, none.host);
      profile.provide(ReproEngines, none.engines);
      profile.provide(ReproEgress, none.egress);
    },
  }),
});
