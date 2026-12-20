import { profileFragment } from '@archimancy/archimancy';
import { defineEnvironments } from '@archimancy/runtimes';
import { defineAwsEksRuntime } from '@archimancy/runtimes/aws-eks';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './app';

// The production layout: plain data, selected by a profile. Source keeps its fine-grained placement.
export const productionLayout = profileFragment('support-inbox.production-layout', profile => {
  profile.defaults({
    layout: {
      streams: [
        // The base group: every stream processor on the `support` database not named by another group.
        { name: 'reactions', members: [{ database: 'support' }] },
        // A second group on the same database must say why it exists.
        { name: 'summaries', members: ['summarize-new-message-create'], reason: 'load',
          note: 'Summaries are slow; a backlog must not delay ticket triage.' },
      ],
    },
  });
});

export const environments = defineEnvironments(application, {
  databases: ['support'],
  // `local` keeps source placement; `local-production` runs the production layout on your machine.
  local: defineLocalRuntime({ variants: { production: { fragments: [productionLayout] } } }),
  production: defineAwsEksRuntime({ environment: 'production', fragments: [productionLayout] }),
});
