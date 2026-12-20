// typecast-file-boundary: a provider selection is recognized structurally before its implementation generic is restored.
// A provider selection by profile variant (`Provider.select(...)`), and the lookup a managed runtime uses to
// resolve the selected implementation. Kept free of the provider catalog, so a generated worker that resolves
// its provider does not bundle the catalog's TypeKro and Kubernetes code.

export interface ApplicationProviderSelectionValue<TImplementation = unknown> {
  readonly kind: 'application-provider-selection';
  readonly selector: string;
  readonly cases: Readonly<Record<string, TImplementation>>;
  readonly default: TImplementation;
}

/** @internal The metadata key on a provider that carries its selection. */
export const applicationProviderSelectionMetadata = Symbol.for(
  'Archimancy.ApplicationProviderSelection',
);

export function applicationProviderSelectionFor<TImplementation>(
  value: unknown,
): ApplicationProviderSelectionValue<TImplementation> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  if (isApplicationProviderSelection(value)) {
    return value as ApplicationProviderSelectionValue<TImplementation>;
  }
  if (
    Reflect.get(value, 'kind') === 'applicationProvider'
    && Reflect.get(value, 'implementation')
  ) {
    return applicationProviderSelectionFor<TImplementation>(
      Reflect.get(value, 'implementation'),
    );
  }
  const selection = Reflect.get(value, applicationProviderSelectionMetadata);
  return isApplicationProviderSelection(selection)
    ? selection as ApplicationProviderSelectionValue<TImplementation>
    : undefined;
}

export function isApplicationProviderSelection(value: unknown): value is ApplicationProviderSelectionValue {
  return Boolean(
    value
    && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'application-provider-selection'
    && typeof Reflect.get(value, 'selector') === 'string'
    && Reflect.get(value, 'cases')
    && typeof Reflect.get(value, 'cases') === 'object'
    && Object.hasOwn(value, 'default'),
  );
}
