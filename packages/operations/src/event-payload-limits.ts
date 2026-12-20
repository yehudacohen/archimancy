/** Default maximum serialized byte size for a durable event payload (1 MiB). */
export const DEFAULT_APPLICATION_EVENT_MAX_PAYLOAD_BYTES = 1_048_576;

export interface ApplicationEventPayloadTooLargeDetails {
  readonly contractName: string;
  readonly contractVersion?: string;
  readonly payloadBytes: number;
  readonly maxPayloadBytes: number;
}

/**
 * Thrown at event write time when a serialized event payload exceeds the
 * durable stream payload byte limit, preventing producers from writing events
 * that downstream stream processors cannot consume.
 */
export class ApplicationEventPayloadTooLargeError extends Error {
  readonly code = 'ARCHIMANCY_EVENT_PAYLOAD_TOO_LARGE';
  readonly contractName: string;
  readonly contractVersion: string | undefined;
  readonly payloadBytes: number;
  readonly maxPayloadBytes: number;

  constructor(details: ApplicationEventPayloadTooLargeDetails) {
    const qualified = details.contractVersion
      ? `${details.contractName}.${details.contractVersion}`
      : details.contractName;
    super(
      `ARCHIMANCY_EVENT_PAYLOAD_TOO_LARGE: Event ${qualified} serialized payload is ${details.payloadBytes} bytes and exceeds the ${details.maxPayloadBytes}-byte limit.`,
    );
    this.name = 'ApplicationEventPayloadTooLargeError';
    this.contractName = details.contractName;
    this.contractVersion = details.contractVersion;
    this.payloadBytes = details.payloadBytes;
    this.maxPayloadBytes = details.maxPayloadBytes;
  }
}

export function resolveApplicationEventMaxPayloadBytes(override?: number): number {
  if (override !== undefined) {
    if (!Number.isSafeInteger(override) || override < 1) {
      throw new Error('Application event maxPayloadBytes must be a positive safe integer.');
    }
    return override;
  }
  return DEFAULT_APPLICATION_EVENT_MAX_PAYLOAD_BYTES;
}

export function measureApplicationEventPayloadBytes(payload: unknown): number {
  const serialized = JSON.stringify(payload);
  if (serialized === undefined) return 0;
  return Buffer.byteLength(serialized, 'utf8');
}

export interface AssertApplicationEventPayloadSizeOptions {
  readonly contractName: string;
  readonly contractVersion?: string;
  readonly maxPayloadBytes?: number;
}

/**
 * Measures serialized UTF-8 byte size of an event payload at write time and
 * fails loudly with {@link ApplicationEventPayloadTooLargeError} when it
 * exceeds the configured limit (default 1,048,576 bytes).
 */
export function assertApplicationEventPayloadSize(
  payload: unknown,
  options: AssertApplicationEventPayloadSizeOptions,
): number {
  const maxPayloadBytes = resolveApplicationEventMaxPayloadBytes(options.maxPayloadBytes);
  const payloadBytes = measureApplicationEventPayloadBytes(payload);
  if (payloadBytes > maxPayloadBytes) {
    throw new ApplicationEventPayloadTooLargeError({
      contractName: options.contractName,
      ...(options.contractVersion ? { contractVersion: options.contractVersion } : {}),
      payloadBytes,
      maxPayloadBytes,
    });
  }
  return payloadBytes;
}
