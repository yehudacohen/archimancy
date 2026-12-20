import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { applicationCapabilityImplementationMetadata } from '../src/application-capability-implementation.js';
import { WorkflowEngine } from '../src/application-providers.js';

// A provider constructor states the same maturity as the public contract of
// the runtime package that implements it.
it('declares the Rivet workflow engine at its runtime package contract maturity', () => {
  const contract: { readonly packages: readonly { readonly name: string; readonly contract: { readonly maturity: string } }[] } =
    JSON.parse(readFileSync(new URL('../../../docs/v0.9-public-contract.json', import.meta.url), 'utf8'));
  const runtimePackage = contract.packages.find((entry) => entry.name === '@archimancy/runtime-rivet');
  const metadata = applicationCapabilityImplementationMetadata(WorkflowEngine.rivet());
  expect(metadata?.runtimeAdapter.startsWith('@archimancy/runtime-rivet/')).toBe(true);
  expect(metadata?.maturity).toBe(runtimePackage?.contract.maturity);
});
