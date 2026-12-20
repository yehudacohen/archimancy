import {
  ActorRuntime,
  app,
  CelldOperator,
  KubernetesCluster,
  ObjectStorage,
} from '@archimancy/archimancy';

const application = app('profile-selected-celld-proof', {
  namespace: 'profile-selected-celld-proof',
});

const state = ObjectStorage.s3({
  name: 'actor-state',
  bucket: 'profile-selected-celld-proof',
  region: 'us-east-1',
  endpoint: 'https://objects.example.test',
  credentialsSecret: {
    apiVersion: 'v1',
    kind: 'Secret',
    name: 'actor-state',
    namespace: 'profile-selected-celld-proof',
  },
  ownership: 'external',
});

application.provide(ObjectStorage, state);
application.profile('starter', (profile) => {
  profile.provide(
    ActorRuntime,
    ActorRuntime.celld({ replicas: 1, stateStore: state }),
  );
});
const cluster = KubernetesCluster.current({ namespace: 'profile-selected-celld-proof' });
const operator = CelldOperator.external({ cluster,
  crd: { name: 'celldfleets.celld.archimancy.io', uid: 'retained-crd-uid' },
  deployment: { namespace: 'celld-system', name: 'celld-operator', uid: 'retained-controller-uid',
    image: `registry.example.test:32080/celld/operator@sha256:${'a'.repeat(64)}`,
    replicas: 2, serviceAccountName: 'celld-operator' },
});
application.profile('external', (profile) => {
  profile.provide(CelldOperator, operator);
  profile.provide(ActorRuntime, ActorRuntime.celld({ cluster, stateStore: state, operator }));
});

export const profileSelectedCelldProof = application.composition;
