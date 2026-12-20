// typecast-file-boundary: widens generic typed ML providers to the base MLModel capability token before wrapping.
import {
  type ApplicationCapabilityImplementation,
  type ApplicationCapabilityImplementationOptions,
  defineApplicationCapabilityImplementation,
  defineApplicationProvider,
} from '@archimancy/archimancy';

interface BaseMLModelProviderContract {
  readonly kind: string;
  readonly provider: string;
  readonly providerVersion: string;
  readonly servingIdentity: string;
  readonly artifact: {
    readonly digest: string;
    readonly modelVersion: string;
  };
  readonly capabilities: readonly string[];
  readonly deterministic: boolean;
  readonly locality: 'local' | 'cluster' | 'remote';
  readonly predict: (...args: never[]) => unknown;
}

function isBaseMLModelProvider(value: unknown): value is BaseMLModelProviderContract {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<BaseMLModelProviderContract>;
  return typeof candidate.kind === 'string'
    && typeof candidate.provider === 'string'
    && typeof candidate.providerVersion === 'string'
    && typeof candidate.servingIdentity === 'string'
    && typeof candidate.deterministic === 'boolean'
    && (candidate.locality === 'local' || candidate.locality === 'cluster' || candidate.locality === 'remote')
    && typeof candidate.predict === 'function'
    && Array.isArray(candidate.capabilities)
    && Boolean(candidate.artifact && typeof candidate.artifact === 'object' && typeof candidate.artifact.digest === 'string');
}

const mlModelBaseProviderToken = defineApplicationProvider<BaseMLModelProviderContract>({
  interface: 'MLModel',
  version: 'v1alpha1',
  description: 'Provider-neutral predictive model implementation.',
  requirements: ['content-addressed artifact', 'typed prediction receipts'],
  guarantees: ['input/output schema validation', 'redacted provenance evidence'],
  accepts: isBaseMLModelProvider,
});

export function defineMLModelCapabilityImplementation<
  TImplementation extends object,
>(
  options: ApplicationCapabilityImplementationOptions<TImplementation>,
): ApplicationCapabilityImplementation<TImplementation> {
  return defineApplicationCapabilityImplementation(
    mlModelBaseProviderToken,
    options as unknown as ApplicationCapabilityImplementationOptions<BaseMLModelProviderContract>,
  ) as unknown as ApplicationCapabilityImplementation<TImplementation>;
}
