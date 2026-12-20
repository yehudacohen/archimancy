import type { KubernetesApplicationBuilder } from '@archimancy/archimancy';
import { entity, type } from '@archimancy/archimancy/dsl';

export function installPackageGateway<TSpec extends object, TStatus extends object>(
  application: KubernetesApplicationBuilder<TSpec, TStatus>,
) {
  const Item = application.crd(entity('ReadinessItem', {
    spec: type({ label: 'string' }),
    status: type({ ready: 'boolean' }),
  }), {
    apiVersion: 'identity-fixture.example/v1alpha1',
  });
  const ReadItem = Item.view({
    input: type({}),
    output: type({ name: 'string' }).array(),
    authorize: () => false,
    select: {
      namespace: 'identity-fixture',
      fieldSelector: () => 'metadata.name=fixture',
      limit: () => 1,
    },
  }, function readItem(item) {
    return { name: item.metadata.name };
  });
  application.gateway('package-identity', {
    visibility: 'internal',
    queries: [ReadItem],
    deployment: {
      namespace: 'identity-fixture',
      cursorSecret: { name: 'fixture-cursor', key: 'key' },
      authenticate: async () => { throw new Error('Fixture gateway accepts no user requests.'); },
    },
  });
  return ReadItem;
}
