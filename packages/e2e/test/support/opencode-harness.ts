import { OpenCodeHarnessProvider } from '@archimancy/dev/agent/opencode-code-harness';
import type { ApplicationProcessActorRuntime, ProcessSecretSource } from '@archimancy/runtime/process-actor-runtime';

/** Environment variable through which only the OpenCode server process receives the model key. */
export const openCodeModelKeyEnvironment = 'ARCHIMANCY_MODEL_KEY';

/**
 * The maintained OpenCode harness on a process host, pointed at one
 * OpenAI-compatible model. The config names the key as `{env:...}`, so the key
 * is never part of the config text; the host injects it into the server only.
 */
export function openCodeHarnessOnHost(options: {
  readonly host: ApplicationProcessActorRuntime;
  readonly actor: { readonly id: string; readonly key: string };
  readonly model: { readonly baseURL: string; readonly modelId: string; readonly contextTokens?: number };
  readonly modelKey: ProcessSecretSource;
}): OpenCodeHarnessProvider {
  return new OpenCodeHarnessProvider({
    host: options.host,
    actor: options.actor,
    protocolVersion: 'latest-v2',
    environment: {
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        $schema: 'https://opencode.ai/config.json',
        model: `archimancy/${options.model.modelId}`,
        provider: {
          archimancy: {
            npm: '@ai-sdk/openai-compatible',
            name: 'Archimancy selected model',
            options: { baseURL: options.model.baseURL, apiKey: `{env:${openCodeModelKeyEnvironment}}` },
            models: { [options.model.modelId]: { name: options.model.modelId, limit: { context: options.model.contextTokens ?? 32_768, output: 4_096 } } },
          },
        },
      }),
      OPENCODE_DISABLE_MODELS_FETCH: 'true',
    },
    secrets: [{ kind: 'environment', name: openCodeModelKeyEnvironment, secret: options.modelKey }],
    model: { providerID: 'archimancy', modelID: options.model.modelId },
  });
}
