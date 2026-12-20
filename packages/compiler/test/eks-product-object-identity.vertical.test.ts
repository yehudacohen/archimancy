import { app, applicationGraphFor, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { applicationEksProductObjectAccessAnnotation, applicationEksProductTaskObjectOperationsAnnotation } from '@archimancy/deployment-contract';
import { compileApplicationEksProductPlan } from '@archimancy/deployment-compiler';
import { expect, it, vi } from 'vitest';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { applicationEksObjectStorageBinding } from '../src/application-object-storage-environment.js';
import { bindEksProductWorkloads } from '../src/pipeline/eks-product-workloads.js';

it('gives only the workloads selecting the EKS object bucket its Pod Identity binding', () => {
  const platform = neutralPlatformOutputs();
  const outputs = { ...platform, retained: { ...platform.retained, buckets: platform.retained.buckets.map(bucket =>
    bucket.id === 'objects-alpha' ? { ...bucket, name: 'entries-test-objects' } : bucket) } };
  const { bindings } = compileApplicationEksProductPlan(outputs, {
    product: 'entries', environment: 'staging', objects: { bucket: 'objects-alpha' },
  });
  const storage = bindings.objects;
  if (!storage) throw new Error('Expected an object storage binding.');
  const application = app('entries', { namespace: bindings.namespace });
  application.profile('aws-platform', profile => profile.provide(TransactionalDatabase, Database.postgres.local()));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected the fixture graph.');
  vi.stubEnv('ARCHIMANCY_PLATFORM_BINDINGS', JSON.stringify(bindings));
  try {
    const provider = { kind: 's3', ownership: 'external', bucket: storage.bucket, region: storage.region, prefix: storage.prefix };
    expect(applicationEksObjectStorageBinding(provider, bindings.namespace)).toEqual(storage);
    expect(applicationEksObjectStorageBinding(provider, 'foreign-namespace')).toBeUndefined();
    expect(applicationEksObjectStorageBinding({ ...provider, prefix: 'other/' }, bindings.namespace)).toBeUndefined();
    const makeWorkload = (name: string, prefix: string, operations: string, serviceAccountName?: string) => ({
      kind: 'Deployment', apiVersion: 'apps/v1', metadata: { name, namespace: bindings.namespace,
        annotations: { [applicationEksProductTaskObjectOperationsAnnotation]: operations } },
      spec: { template: { spec: { ...(serviceAccountName ? { serviceAccountName } : {}), containers: [{ name: 'runtime', env: [
        { name: 'ARCHIMANCY_TASK_OBJECT_BUCKET', value: storage.bucket }, { name: 'ARCHIMANCY_TASK_OBJECT_PREFIX', value: prefix },
      ] }] } } },
    });
    const other = makeWorkload('other', 'other/', 'get');
    const report = makeWorkload('report', storage.prefix, 'head,delete', 'report-rbac');
    const compiled = bindEksProductWorkloads([
      makeWorkload('ingest', storage.prefix, 'put'),
      { ...report, metadata: { ...report.metadata, labels: { 'app.kubernetes.io/component': 'application-host' } } }, other,
    ], bindings, graph, application.implementationPlan('aws-platform'), []);
    expect(compiled[0]).toMatchObject({ metadata: { annotations: { [applicationEksProductObjectAccessAnnotation]:
      expect.stringMatching(/^\{"serviceAccount":"entries-objects-[a-f0-9]{12}","provisionServiceAccount":true,"operations":\["put"\]\}$/u) } },
      spec: { template: { spec: { serviceAccountName: expect.stringMatching(/^entries-objects-[a-f0-9]{12}$/u) } } } });
    expect(compiled[1]).toMatchObject({ metadata: { annotations: { [applicationEksProductObjectAccessAnnotation]:
      JSON.stringify({ serviceAccount: 'report-rbac', provisionServiceAccount: false, operations: ['delete', 'head'] }) } },
      spec: { template: { spec: {
        serviceAccountName: 'report-rbac', securityContext: { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } },
        containers: [{ securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } } }],
      } } } });
    expect(compiled[2]).toEqual(other);
    expect(() => bindEksProductWorkloads([makeWorkload('bad', storage.prefix, 'get', 'default')],
      bindings, graph, application.implementationPlan('aws-platform'), [])).toThrow('PRODUCT_OBJECT_SERVICE_ACCOUNT_REQUIRED');
    expect(() => bindEksProductWorkloads([makeWorkload('bad', storage.prefix, '')],
      bindings, graph, application.implementationPlan('aws-platform'), [])).toThrow('PRODUCT_OBJECT_OPERATIONS_REQUIRED');
  } finally {
    vi.unstubAllEnvs();
  }
});
