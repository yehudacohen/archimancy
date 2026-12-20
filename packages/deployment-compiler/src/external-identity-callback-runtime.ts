import type { ApplicationImplementationPlanNode, ApplicationImplementationPlan,
  ApplicationProviderCallbackRuntimeContract, ApplicationSerializedCallbackContract } from '@archimancy/core';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { localOryContributorId } from './local-ory-contribution.js';

/** Portable structural check for ordinary serialized dependency DTOs. Like the
 * existing canonical JSON contract, this is not a hostile-JavaScript reflection
 * membrane: portable JavaScript cannot identify a Proxy without observing it.
 * The Node Source owner separately rejects proxies before resolver reproof.
 * No cache replay, Source read, binding or callback authority is issued here. */
function validPreparationInput(value:unknown):boolean {
  if(!value||typeof value!=='object'||Array.isArray(value)
    ||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return false;
  const keys=Reflect.ownKeys(value);
  if(keys.length!==2||keys.some(key=>key!=='bindingNames'&&key!=='providerNodeIds'))return false;
  for(const name of ['bindingNames','providerNodeIds']) {
    const field=Object.getOwnPropertyDescriptor(value,name);
    if(!field?.enumerable||!Object.hasOwn(field,'value'))return false;
    const names:unknown=field.value;
    if(!Array.isArray(names)||Object.getPrototypeOf(names)!==Array.prototype)return false;
    const length=Object.getOwnPropertyDescriptor(names,'length')?.value;
    if(typeof length!=='number'||!Number.isSafeInteger(length)||length<0||Reflect.ownKeys(names).length!==length+1)return false;
    const seen=new Set<string>();
    for(let index=0;index<length;index++) {
      const item=Object.getOwnPropertyDescriptor(names,String(index));
      if(!item?.enumerable||!Object.hasOwn(item,'value')||typeof item.value!=='string'||!item.value||seen.has(item.value))return false;
      seen.add(item.value);
    }
  }
  return true;
}
function validPreparationMetadata(dependencies:object):boolean {
  for(const key of ['preparationKey','preparationInput']) {
    const field=Object.getOwnPropertyDescriptor(dependencies,key);
    if(!field)continue;
    if(!field.enumerable||!Object.hasOwn(field,'value'))return false;
    const value:unknown=field.value;
    if(value===undefined)continue; // Existing optional-field/legacy contract.
    if(key==='preparationKey'?(typeof value!=='string'||!/^[a-f0-9]{64}$/u.test(value)):!validPreparationInput(value))return false;
  }
  return true;
}

/** @internal Recomputed content stamp; it does not issue callback origin or lifecycle authority. */
export function applicationProviderCallbackRuntimeDigest(runtime: ApplicationProviderCallbackRuntimeContract, label: string): string {
  const invalid = (detail: string): never => { throw new Error(`IMPLEMENTATION_CALLBACK_RUNTIME_INVALID: ${label} ${detail}`); };
  if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)
    || Object.keys(runtime).sort().join(',') !== (runtime.authenticationMode === undefined ? 'callbacks,digest,kind,validate' : 'authenticationMode,callbacks,digest,kind,validate')
    || (runtime.authenticationMode !== undefined && runtime.authenticationMode !== 'provider-evidence')
    || runtime.kind !== 'captured-identity-callbacks' || !Array.isArray(runtime.callbacks) || runtime.callbacks.length !== 4) invalid('declaration');
  const operations = ['authenticate','authenticateOptional','handle','ready'];
  const validate = (callback: ApplicationSerializedCallbackContract) => {
    if (!callback || typeof callback !== 'object' || Array.isArray(callback)
      || typeof callback.source !== 'string' || !callback.source.trim()
      || Object.keys(callback).some(key => !['source','dependencies','location','unresolved'].includes(key))
      || callback.unresolved !== undefined) invalid('capture');
    const dependencies = callback.dependencies;
    if (dependencies && (typeof dependencies !== 'object' || Array.isArray(dependencies)
      || typeof dependencies.source !== 'string' || typeof dependencies.resolveDir !== 'string'
      || !dependencies.resolveDir.startsWith('/') || Object.keys(dependencies).some(key => !['source','resolveDir','analysisSource','preparationKey','preparationInput'].includes(key))
      || (dependencies.analysisSource !== undefined && typeof dependencies.analysisSource !== 'string')
      || !validPreparationMetadata(dependencies))) invalid('dependencies');
    const location = callback.location;
    if (location && (typeof location !== 'object' || Array.isArray(location) || typeof location.file !== 'string'
      || !Number.isInteger(location.line) || !Number.isInteger(location.column)
      || Object.keys(location).sort().join(',') !== 'column,file,line')) invalid('location');
  };
  for (const [index, entry] of runtime.callbacks.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || Object.keys(entry).sort().join(',') !== 'callback,operation' || entry.operation !== operations[index]) invalid('operation');
    validate(entry.callback);
  }
  validate(runtime.validate);
  // Hash the complete original callback metadata, including preparation keys
  // and ordered resolver inputs. Schema acceptance is not a source reproof.
  const digest = digestApplicationDeploymentValue({ kind: runtime.kind,
    ...(runtime.authenticationMode ? { authenticationMode: runtime.authenticationMode } : {}), callbacks: runtime.callbacks, validate: runtime.validate });
  if (runtime.digest !== digest) invalid('digest');
  return digest;
}

/** @internal Only captured identity leaves with no unproved obligations can be constructed. */
export function applicationExternalIdentityCallbackRuntime(implementation: ApplicationImplementationPlanNode,
  plan: Pick<ApplicationImplementationPlan, 'bindings' | 'dependencies' | 'implementations'>): ApplicationProviderCallbackRuntimeContract | undefined {
  const runtime = implementation.callbackRuntime;
  if (!runtime) return undefined;
  if (implementation.identity.capability.interface !== 'IdentityProvider@v1alpha1'
    // External identity, or an Ory stack the application owns (its callbacks still run in workloads).
    || !((implementation.lifecycle === 'external' && !implementation.deploymentContributor)
      || (implementation.lifecycle === 'application' && implementation.deploymentContributor === localOryContributorId))
    || implementation.deploymentFamily || implementation.privateRuntime
    || implementation.callableRuntime !== undefined) return undefined;
  // An unqualified callback is a selected root, never an inferred inline leaf.
  // Origin is still issued by the selected graph/capsule proof, not this predicate.
  if (!implementation.identity.capability.qualifier) {
    const bindings = plan.bindings.filter(binding => binding.implementation === implementation.id);
    if (bindings.length !== 1 || bindings[0]?.capability.interface !== 'IdentityProvider@v1alpha1'
      || bindings[0].capability.qualifier !== undefined) return undefined;
  }
  // Retain real explicit DB edges. This static check is not a connection/credential grant:
  // the consuming workload must separately prove the selected DB connection.
  const edges = plan.dependencies.filter(edge => edge.consumer === implementation.id);
  if (edges.some(edge => {
    const dependency = plan.implementations.find(candidate => candidate.id === edge.dependency);
    return edge.visibility !== 'explicitly-provided' || edge.requirement.interface !== 'TransactionalDatabase@v1alpha1'
      || dependency?.identity.capability.interface !== 'TransactionalDatabase@v1alpha1'
      || edge.operations.length === 0 || edge.operations.some(operation => operation !== 'database.read' && operation !== 'database.write');
  })) return undefined;
  applicationProviderCallbackRuntimeDigest(runtime, implementation.id);
  return runtime;
}
