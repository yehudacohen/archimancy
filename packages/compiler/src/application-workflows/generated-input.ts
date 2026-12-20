import { reproveGeneratedBuildInputs, writeGeneratedBuildInput, type GeneratedBuildInput } from '../bundling/generated-build-input.js';

export type WorkflowGeneratedInput = GeneratedBuildInput;
export const writeWorkflowGeneratedInput = writeGeneratedBuildInput;

/** Keep the workflow's existing refusal at its witnessed generated input boundary. */
export async function assertWorkflowGeneratedInputsCurrent(inputs: readonly WorkflowGeneratedInput[]): Promise<void> {
  if (await reproveGeneratedBuildInputs(inputs)) throw new Error('WORKFLOW_RUNTIME_BATCH_GENERATED_INPUT_CHANGED');
}
