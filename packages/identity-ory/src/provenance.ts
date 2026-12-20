const trustedOryAdapterErrors = new WeakSet<object>();

export function trustOryAdapterError<T extends object>(error: T): T {
  trustedOryAdapterErrors.add(error);
  return error;
}

export function isTrustedOryAdapterError(value: unknown): value is object {
  return typeof value === 'object' && value !== null
    && trustedOryAdapterErrors.has(value);
}
