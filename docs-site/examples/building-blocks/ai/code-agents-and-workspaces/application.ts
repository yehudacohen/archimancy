import { AI } from '@archimancy/ai';
import { codeAgent } from '@archimancy/code-agent';
import {
  application,
  TemplateHarness,
  TemplateProcesses,
  TemplateSource,
  TemplateWorkspace,
} from './app.js';
import './environments.js'; // Profiles must be declared before the agent injects its capabilities.

// The model is a logical name with the capabilities the agent needs; the harness resolves it.
const TemplateModel = AI.model('template-editor', { capabilities: [AI.chat, AI.tools] });

// An agent that edits the inbox's reply templates in a leased workspace and validates the result.
export const TemplateEditor = application.include(codeAgent('template-editor.v1', {
  identity: application.serviceIdentity('template-editor'),
  model: TemplateModel,
  harness: TemplateHarness,
  workspace: TemplateWorkspace,
  source: TemplateSource,
  process: TemplateProcesses,
  validation: [{ executable: 'node', arguments: ['scripts/check-templates.mjs'], timeoutMs: 60_000 }],
  workspacePolicy: { ttlMs: 30 * 60_000, disposition: 'retain' },
  timeoutMs: 10 * 60_000,
}));

// A support lead asks for a template fix. The request ID makes a retried request the same run.
export async function proposeTemplateFix(request: { readonly id: string; readonly instruction: string }) {
  const result = await TemplateEditor({
    repositoryId: 'reply-templates',
    instruction: request.instruction,
    idempotencyKey: request.id,
  });
  if (result.status !== 'completed') return { proposed: false as const, reason: result.reason };
  return { proposed: true as const, revision: result.revision, summary: result.summary };
}

// Stop a run that is still in progress. A finished run reports alreadyTerminal.
export async function withdrawTemplateFix(requestId: string) {
  return TemplateEditor.cancel({ repositoryId: 'reply-templates', idempotencyKey: requestId });
}

export const composition = application.composition;
