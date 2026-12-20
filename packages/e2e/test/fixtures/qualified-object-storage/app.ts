import { ApplicationHost, app, applicationGraphFor, IdentityProvider, ObjectStorage } from '@archimancy/archimancy';
import { applicationDeploymentGraphForImplementationPlan, applicationObjectStorageEnvironment } from '@archimancy/deployment-compiler';

// The older v07 facade fixture has a fixed example endpoint and no selected
// ApplicationHost. Keep it unchanged; this fixture binds an admitted external
// installation without claiming its bucket, credentials or service lifecycle.
export function qualifiedObjectStorageApplication(connection: {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly prefix: string;
}) {
  const application = app('qualified-object-storage', { namespace: 'storage-proof' });
  application.profile('external', profile => profile.provide(ApplicationHost, ApplicationHost.managed()));
  application.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter', application: 'qualified-object-storage', subject: 'reader',
    audience: ['qualified-object-storage'], catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
  }));
  application.provide(ObjectStorage, ObjectStorage.s3({
    ...connection, name: 'admitted-external-objects', ownership: 'external', forcePathStyle: true,
    credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'qualified-object-credentials', namespace: 'storage-proof' },
  }));
  application.objectStore('documents', {
    mode: 'immutable', maxObjectBytes: 1024, contentTypes: ['text/plain'],
    browser: { upload: 'signed', download: 'signed', ttlSeconds: 30 },
  });
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Expected authored object-storage graph.');
  const graph = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('external'));
  const provider = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'ObjectStorage');
  if (!provider) throw new Error('Expected selected external object-storage provider.');
  // The workload environment contract shared by every target lowering.
  const environment = applicationObjectStorageEnvironment(graph, 'storage-proof', 'Qualified object-storage fixture');
  return { graph, environment, provider };
}
