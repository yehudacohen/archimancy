import { app } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { AgentHarness, CodeWorkspace, ProcessRunner, SourceRepository } from '@archimancy/code-agent';

// The installation spec names the profile each environment selects: 'local' or 'cluster'.
export const application = app('support-inbox', {
  spec: type({ profile: "'local' | 'cluster'" }),
  status: type({ ready: 'boolean' }),
});

// The four capabilities a code agent needs, named for the reply-templates repository.
// Each profile provides the real implementations.
export const TemplateHarness = AgentHarness.named('reply-templates');
export const TemplateWorkspace = CodeWorkspace.named('reply-templates');
export const TemplateSource = SourceRepository.named('reply-templates');
export const TemplateProcesses = ProcessRunner.named('reply-templates');
