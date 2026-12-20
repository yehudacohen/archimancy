// Pure origin/refusal tests. No compiler child, build, provider or filesystem
// action is launched; joined positive issuance is a separate real-child gate.
import { expect, it } from 'vitest';
import { inspectJoinedLocalDevWorkflowEmission } from '../src/pipeline/local-dev-workflow-joined-emission.js';
import { localDevWorkflowContract } from './fixtures/local-dev-workflow-contract.js';
import {
  assertLocalRuntimeCompilerGenerationCompletion,
  isIssuedLocalRuntimeCompilerEmissionResult,
  localRuntimeCompilerGenerationCompletion,
  localRuntimeCompilerEmissionInput,
  snapshotLocalRuntimeCompilerEmissionResult,
} from '../src/pipeline/local-runtime-compiler-process.js';

it('does not issue generation completion from a valid decoded child-shaped result', () => {
  const result = snapshotLocalRuntimeCompilerEmissionResult({
    manifestJsonPath: '/neutral-private/original/typekro/typekro-composition.json',
    manifestDigest: 'sha256:' + 'a'.repeat(64), consumedWeb: false,
    privateConfigurationFiles: [], privateCredentialRegistrations: [], capturedHostMembers: [],
  });
  expect(isIssuedLocalRuntimeCompilerEmissionResult(result)).toBe(false);
  expect(() => localRuntimeCompilerGenerationCompletion(result)).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
  expect(() => localRuntimeCompilerGenerationCompletion({ ...result })).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
});

it('refuses structural and trapping receipts without inspecting fields or disclosing the requested path', () => {
  const directory = '/neutral-private/never-authorized';
  const structural = Object.freeze({ directory });
  expect(() => assertLocalRuntimeCompilerGenerationCompletion(structural, directory)).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
  let reads = 0;
  const trapping = new Proxy(structural, { get() { reads++; throw new Error('FIELDS_MUST_NOT_BE_READ'); } });
  let failure: unknown;
  try { assertLocalRuntimeCompilerGenerationCompletion(trapping, directory); } catch (cause) { failure = cause; }
  expect(String(failure)).toContain('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
  expect(String(failure)).not.toContain(directory); expect(reads).toBe(0);
});


it('refuses baseline input from decoded, structural or trapping results before reading fields', () => {
  let reads = 0;
  const decoded = snapshotLocalRuntimeCompilerEmissionResult({ manifestJsonPath: '/neutral-private/original/typekro/typekro-composition.json',
    manifestDigest: 'sha256:' + 'a'.repeat(64), consumedWeb: false, privateConfigurationFiles: [], privateCredentialRegistrations: [], capturedHostMembers: [] });
  const descriptor = { entrypoint: '/neutral-private/source.ts', compositionName: 'composition', profile: 'local', outDir: '/neutral-private/output',
    sourceBundleDigest: 'a'.repeat(64), graphDigest: 'a'.repeat(64), sourcePlanDigest: 'a'.repeat(64), requirementsDigest: 'a'.repeat(64),
    expectedRuntimeSourceIdentity: 'a'.repeat(64), retainedOutputBudgetBytes: 1024, configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] };
  const trapped = new Proxy(decoded, { get() { reads++; throw Error('NEUTRAL_DO_NOT_READ_RESULT_FIELDS'); } });
  for (const result of [decoded, { ...decoded }, descriptor, trapped, undefined]) {
    expect(() => localRuntimeCompilerEmissionInput(result)).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
  }
  expect(reads).toBe(0);
});

it('cannot recover workflow emission correspondence from JSON or a forged result, before inspecting a contract', () => {
  let reads = 0;
  const contract = new Proxy(localDevWorkflowContract(1,false),{ get() { reads++; throw new Error('PRIVATE_CONTRACT'); } });
  const decoded = snapshotLocalRuntimeCompilerEmissionResult({ manifestJsonPath:'/neutral/typekro/typekro-composition.json',manifestDigest:`sha256:${'a'.repeat(64)}`,
    consumedWeb:false,privateConfigurationFiles:[],privateCredentialRegistrations:[],capturedHostMembers:[],
    workflowQualification:{ kind:'qualification-emission-candidate',workerId:'worker.neutral',sourcePath:'/neutral/workflow.mjs',digest:`sha256:${'a'.repeat(64)}`,
      sizeBytes:1,generatedSourceDigest:`sha256:${'b'.repeat(64)}`,membershipDigest:`sha256:${'c'.repeat(64)}` } });
  for (const value of [undefined,decoded,{ ...decoded },JSON.parse(JSON.stringify(decoded)),new Proxy(decoded,{ get() { reads++; throw new Error('PRIVATE_RESULT'); } })])
    expect(() => inspectJoinedLocalDevWorkflowEmission(value,contract)).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
  expect(reads).toBe(0);
});
