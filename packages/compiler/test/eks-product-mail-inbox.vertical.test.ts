import { app, applicationGraphFor, Database, Scheduler, TransactionalDatabase } from '@archimancy/archimancy';
import { compileApplicationEksProductPlan } from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { neutralInbox, neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { bindEksProductWorkloads } from '../src/pipeline/eks-product-workloads.js';

const domain = 'mail.entries.test';

it('refuses a product inbox whose fixed receiving schedule has no emitted workload', () => {
  const { bindings } = compileApplicationEksProductPlan(neutralPlatformOutputs({ inbox: neutralInbox }), {
    product: 'entries', environment: 'staging',
    inbox: { domain, region: 'us-east-1', hostedZone: { id: 'ZPRODUCT123', name: 'entries.test' }, scheduleId: 'mail.receive.v1', recipients: [`support@${domain}`] },
  });
  expect(bindings.inbox).toMatchObject({ serviceAccount: 'mail-inbox', scheduleId: 'mail.receive.v1' });
  const application = app('entries', { namespace: bindings.namespace });
  const Receiving = Scheduler.named('mail-receiving');
  const scheduler = Scheduler.local();
  application.provide(Receiving, scheduler);
  application.profile('aws-platform', profile => {
    profile.provide(TransactionalDatabase, Database.postgres.local());
    profile.provide(Receiving, scheduler);
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected the fixture graph.');
  const workload = { kind: 'Deployment', apiVersion: 'apps/v1', metadata: { name: 'entries-schedule', namespace: bindings.namespace },
    spec: { template: { spec: { containers: [{ name: 'runtime' }] } } } };
  expect(() => bindEksProductWorkloads([workload], bindings, graph, application.implementationPlan('aws-platform'), []))
    .toThrow('PRODUCT_MAIL_INBOX_WORKLOAD_UNRESOLVED');
});
