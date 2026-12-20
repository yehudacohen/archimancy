// The support inbox with Kubernetes objects of its own, declared as typed TypeKro resources.
import { app, type } from '@archimancy/archimancy';
import { kubernetesComposition } from 'typekro';
import { configMap } from 'typekro/kubernetes';

export const application = app('support-inbox', {
  spec: type({ team: 'string', hostname: 'string' }),
  status: type({ ready: 'boolean' }),
  namespace: 'support-inbox',
});

// A reusable TypeKro composition: a branding ConfigMap that the web app mounts.
const brandKit = kubernetesComposition({
  name: 'brand-kit',
  kind: 'BrandKit',
  spec: type({ name: 'string', namespace: 'string', hostname: 'string' }),
  status: type({ ready: 'boolean' }),
}, (spec) => {
  configMap({
    id: 'brandKitConfig',
    metadata: { name: spec.name, namespace: spec.namespace },
    data: { hostname: spec.hostname },
  });
  return { ready: true };
});

// Objects whose values come from each installation's spec.
application.installation.configure((spec, installation) => {
  installation.infra(() => configMap({
    id: 'inboxSettings',
    metadata: { name: 'inbox-settings', namespace: 'support-inbox' },
    data: { team: spec.team, hostname: spec.hostname },
  }));
  installation.infra(() => brandKit({ name: 'brand-kit', namespace: 'support-inbox', hostname: spec.hostname }), {
    name: 'brand-kit',
  });
});

export const composition = application.composition;
