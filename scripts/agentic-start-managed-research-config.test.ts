import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { renderManagedResearchApplicationManifest } from './agentic-start-managed-research-config';

const templatePath = join(
  process.cwd(),
  'packages/start-agentic/src/templates/research/kubernetes/application.research-live.yaml',
);
const templateYaml = readFileSync(templatePath, 'utf8');

describe('renderManagedResearchApplicationManifest', () => {
  it('returns the default OpenRouter manifest byte-for-byte unchanged when no overrides are set', () => {
    expect(renderManagedResearchApplicationManifest(templateYaml, {})).toBe(
      templateYaml,
    );
  });

  it('applies custom OpenAI-compatible inference overrides while preserving webSearch and secret bindings', () => {
    const rendered = renderManagedResearchApplicationManifest(templateYaml, {
      ARCHIMANCY_AGENTIC_START_INFERENCE_ENDPOINT: 'http://inference.local.test:8080/v1',
      ARCHIMANCY_AGENTIC_START_INFERENCE_MODEL: 'local-openai-compatible-model',
      ARCHIMANCY_AGENTIC_START_INFERENCE_ALLOW_INSECURE_HTTP: '1',
      ARCHIMANCY_AGENTIC_START_INFERENCE_API_KEY_VAR: 'LOCAL_INFERENCE_API_KEY',
    });

    // typecast: the rendered manifest is test-owned YAML; the assertions below check its shape.
    const parsed = parse(rendered) as {
      metadata: { name: string };
      spec: {
        profile: string;
        providers: {
          inference: {
            endpoint: string;
            model: string;
            allowInsecureHttp?: boolean;
            credentialSecretName: string;
            credentialKey: string;
            credentialSource: { kind: string; variable: string };
          };
          webSearch: { secretName: string; secretKey: string };
        };
      };
    };

    expect(parsed.metadata.name).toBe('archimancy-template-project-research-live');
    expect(parsed.spec.profile).toBe('developer');
    expect(parsed.spec.providers.inference).toEqual({
      endpoint: 'http://inference.local.test:8080/v1',
      model: 'local-openai-compatible-model',
      allowInsecureHttp: true,
      credentialSecretName: 'archimancy-template-project-inference',
      credentialKey: 'apiKey',
      credentialSource: {
        kind: 'hostEnvironment',
        variable: 'LOCAL_INFERENCE_API_KEY',
      },
    });
    expect(parsed.spec.providers.webSearch).toEqual({
      secretName: 'archimancy-template-project-web-search',
      secretKey: 'secret_key',
    });
  });

  it('defaults credentialSource.variable to OPENROUTER_API_KEY when only endpoint/model are overridden', () => {
    const rendered = renderManagedResearchApplicationManifest(templateYaml, {
      ARCHIMANCY_AGENTIC_START_INFERENCE_ENDPOINT: 'https://gateway.example.test/v1',
      ARCHIMANCY_AGENTIC_START_INFERENCE_MODEL: 'custom-model',
    });
    // typecast: the rendered manifest is test-owned YAML; the assertions below check its shape.
    const parsed = parse(rendered) as {
      spec: {
        providers: {
          inference: {
            endpoint: string;
            model: string;
            allowInsecureHttp?: boolean;
            credentialSource: { kind: string; variable: string };
          };
        };
      };
    };

    expect(parsed.spec.providers.inference.endpoint).toBe(
      'https://gateway.example.test/v1',
    );
    expect(parsed.spec.providers.inference.model).toBe('custom-model');
    expect(parsed.spec.providers.inference.allowInsecureHttp).toBeUndefined();
    expect(parsed.spec.providers.inference.credentialSource).toEqual({
      kind: 'hostEnvironment',
      variable: 'OPENROUTER_API_KEY',
    });
  });

  it('selects managed SearXNG engines without touching inference or the secret reference', () => {
    const rendered = renderManagedResearchApplicationManifest(templateYaml, {
      ARCHIMANCY_AGENTIC_START_WEB_SEARCH_ENGINES: 'bing, wikipedia',
    });
    // typecast: the rendered manifest is test-owned YAML; the assertions below check its shape.
    const parsed = parse(rendered) as {
      spec: { providers: { inference: unknown; webSearch: unknown } };
    };
    // typecast: the rendered manifest is test-owned YAML; the assertions below check its shape.
    const template = parse(templateYaml) as typeof parsed;
    expect(parsed.spec.providers.inference).toEqual(template.spec.providers.inference);
    expect(parsed.spec.providers.webSearch).toEqual({
      secretName: 'archimancy-template-project-web-search',
      secretKey: 'secret_key',
      engineNames: ['bing', 'wikipedia'],
    });
    expect(() => renderManagedResearchApplicationManifest(templateYaml, {
      ARCHIMANCY_AGENTIC_START_WEB_SEARCH_ENGINES: 'bing,bing',
    })).toThrow(/ARCHIMANCY_AGENTIC_START_WEB_SEARCH_ENGINES/u);
    expect(() => renderManagedResearchApplicationManifest(templateYaml, {
      ARCHIMANCY_AGENTIC_START_WEB_SEARCH_ENGINES: 'bing,\nserver: {}',
    })).toThrow(/ARCHIMANCY_AGENTIC_START_WEB_SEARCH_ENGINES/u);
  });

  it('rejects invalid allowInsecureHttp values clearly', () => {
    expect(() =>
      renderManagedResearchApplicationManifest(templateYaml, {
        ARCHIMANCY_AGENTIC_START_INFERENCE_ALLOW_INSECURE_HTTP: 'maybe',
      }),
    ).toThrow(/ARCHIMANCY_AGENTIC_START_INFERENCE_ALLOW_INSECURE_HTTP/u);
  });
});
