import { parse, stringify } from 'yaml';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseOptionalBooleanFlag(
  raw: string | undefined,
  envName: string,
): boolean | undefined {
  const trimmed = raw?.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (trimmed === '1' || trimmed === 'true') return true;
  if (trimmed === '0' || trimmed === 'false') return false;
  throw new Error(
    `${envName} must be one of 1, true, 0, or false; received ${JSON.stringify(raw)}.`,
  );
}

/**
 * Comma-separated SearXNG engine names for the managed search the qualification deploys. The
 * selected image's default engine set depends on which upstream engines admit the host's network.
 */
function parseOptionalEngineNames(
  raw: string | undefined,
  envName: string,
): readonly string[] | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const names = trimmed.split(',').map((name) => name.trim());
  if (names.some((name) => !/^[A-Za-z0-9][A-Za-z0-9 ._+&()-]{0,79}$/u.test(name))
    || new Set(names).size !== names.length) {
    throw new Error(
      `${envName} must be a comma-separated list of distinct SearXNG engine names; received ${JSON.stringify(raw)}.`,
    );
  }
  return names;
}

/**
 * Applies optional OpenAI-compatible inference overrides from environment
 * variables, and an optional managed SearXNG engine selection, onto the
 * generated `application.research-live.yaml` manifest.
 * Returns the template untouched when no override variables are set.
 */
export function renderManagedResearchApplicationManifest(
  templateYaml: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const endpoint = env.ARCHIMANCY_AGENTIC_START_INFERENCE_ENDPOINT?.trim();
  const model = env.ARCHIMANCY_AGENTIC_START_INFERENCE_MODEL?.trim();
  const allowInsecureHttp = parseOptionalBooleanFlag(
    env.ARCHIMANCY_AGENTIC_START_INFERENCE_ALLOW_INSECURE_HTTP,
    'ARCHIMANCY_AGENTIC_START_INFERENCE_ALLOW_INSECURE_HTTP',
  );
  const apiKeyVar = env.ARCHIMANCY_AGENTIC_START_INFERENCE_API_KEY_VAR?.trim();
  const engineNames = parseOptionalEngineNames(
    env.ARCHIMANCY_AGENTIC_START_WEB_SEARCH_ENGINES,
    'ARCHIMANCY_AGENTIC_START_WEB_SEARCH_ENGINES',
  );

  if (
    !endpoint
    && !model
    && allowInsecureHttp === undefined
    && !apiKeyVar
    && !engineNames
  ) {
    return templateYaml;
  }

  const parsed = parse(templateYaml);
  if (
    !isRecord(parsed)
    || !isRecord(parsed.spec)
    || !isRecord(parsed.spec.providers)
    || !isRecord(parsed.spec.providers.inference)
    || !isRecord(parsed.spec.providers.webSearch)
  ) {
    throw new Error(
      'Managed research application manifest is missing spec.providers.inference or spec.providers.webSearch.',
    );
  }

  const inference = { ...parsed.spec.providers.inference };
  if (endpoint) {
    inference.endpoint = endpoint;
  }
  if (model) {
    inference.model = model;
  }
  if (allowInsecureHttp === true) {
    inference.allowInsecureHttp = true;
  } else if (allowInsecureHttp === false) {
    delete inference.allowInsecureHttp;
  }
  if (apiKeyVar) {
    const existingSource = isRecord(inference.credentialSource)
      ? inference.credentialSource
      : { kind: 'hostEnvironment' };
    inference.credentialSource = {
      ...existingSource,
      kind: 'hostEnvironment',
      variable: apiKeyVar,
    };
  }

  return stringify(
    {
      ...parsed,
      spec: {
        ...parsed.spec,
        providers: {
          ...parsed.spec.providers,
          inference,
          webSearch: engineNames
            ? { ...parsed.spec.providers.webSearch, engineNames }
            : parsed.spec.providers.webSearch,
        },
      },
    },
    { lineWidth: 0 },
  );
}
