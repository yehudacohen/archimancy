// The operator: a custom resource and the handlers that act on it.
// Import from @archimancy/archimancy/operator, which stays safe to compile to WebAssembly.
import { sdk } from '@archimancy/archimancy/operator';
import { type } from 'arktype';

// Cluster users create EscalationPolicy objects with kubectl or GitOps.
export const EscalationPolicy = sdk.crd({
  apiVersion: 'support.example.com/v1alpha1',
  kind: 'EscalationPolicy',
  spec: type({ team: 'string', afterMinutes: 'number.integer > 0', notify: 'string[]' }),
  status: type({ 'phase?': "'Pending' | 'Active'", 'configMap?': 'string' }),
});

const ConfigMaps = sdk.kubernetes.resource({ apiVersion: 'v1', kind: 'ConfigMap' });
const finalizer = 'support.example.com/escalation';

export const escalations = sdk.operator({
  name: 'escalations',
  resources: { EscalationPolicy },
  // Other kinds the operator reads or watches.
  reads: { ConfigMaps },
  // The only cluster access the operator gets, besides its own resource.
  permissions: [...sdk.permissions.k8s.ConfigMap.manage()],
  // Someone edits or deletes the ConfigMap: reconcile the policy named in its label.
  secondaryWatches: [
    sdk.watch(ConfigMaps).enqueue(EscalationPolicy, {
      map: { mode: 'targetNameFromSourceField', source: { kind: 'label', key: 'support.example.com/policy' } },
    }),
  ],
  handlers: [
    EscalationPolicy.on.reconcile((policy) => {
      const name = policy.names.dnsSafe(`${policy.metadata.name}-escalation`);
      policy.finalizers.add(finalizer);
      policy.apply(policy.k8s.ConfigMap({
        name,
        ...(policy.metadata.namespace ? { namespace: policy.metadata.namespace } : {}),
        labels: { 'support.example.com/policy': policy.metadata.name },
        data: {
          team: policy.spec.team,
          afterMinutes: String(policy.spec.afterMinutes),
          notify: policy.spec.notify.join(','),
        },
      }));
      policy.status.phase = 'Active';
      policy.status.configMap = name;
      policy.events.normal('EscalationApplied', `Escalating ${policy.spec.team} tickets after ${policy.spec.afterMinutes} minutes.`);
    }),
    EscalationPolicy.on.finalize((policy) => {
      const name = policy.names.dnsSafe(`${policy.metadata.name}-escalation`);
      policy.delete(policy.k8s.ConfigMap({ name, ...(policy.metadata.namespace ? { namespace: policy.metadata.namespace } : {}) }));
      policy.finalizers.remove(finalizer);
    }, { finalizer }),
  ],
});
