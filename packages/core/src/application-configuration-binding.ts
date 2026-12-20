/** Portable, unresolved provider configuration contracts. Never reads environment values. */
export const applicationConfigurationBindingVersion =
  'archimancy.configurationBinding/v1alpha1';

export type ApplicationConfigurationValueType =
  | 'string'
  | 'url'
  | 'integer'
  | 'boolean';

export interface ApplicationConfigSourceBinding<T> {
  readonly apiVersion: typeof applicationConfigurationBindingVersion;
  readonly kind: 'config';
  readonly source: 'environment';
  readonly reference: string;
  readonly valueType: ApplicationConfigurationValueType;
  readonly required: boolean;
  readonly default?: T;
  /** Exact non-secret workload source; values remain outside the application graph. */
  readonly kubernetes?: {
    readonly configMapKeyRef: {
      readonly name: string;
      readonly key: string;
      readonly namespace?: string;
    };
  };
  /** Provider-owned URL schemes, checked when the declared source is resolved. */
  readonly urlProtocols?: readonly ('http:' | 'https:')[];
}

export interface ApplicationSecretSourceBinding<TContract = unknown> {
  readonly apiVersion: typeof applicationConfigurationBindingVersion;
  readonly kind: 'secret';
  readonly source: 'environment';
  readonly reference: string;
  readonly required: boolean;
  /** Versioned expected key/schema contract; never resolved credential data. */
  readonly contract?: TContract;
}

export function isApplicationConfigurationBinding(
  value: unknown,
): value is ApplicationConfigSourceBinding<unknown> | ApplicationSecretSourceBinding<unknown> {
  return Boolean(
    value
    && typeof value === 'object'
    && Reflect.get(value, 'apiVersion') === applicationConfigurationBindingVersion
    && (Reflect.get(value, 'kind') === 'config' || Reflect.get(value, 'kind') === 'secret'),
  );
}
