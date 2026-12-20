// Independent supplier parser limits, not application/profile configuration.
export const maximumPreflightBatchInputs = 128;
export const maximumPreflightBatchDescriptorBytes = 2 * 1024 * 1024;
export const maximumPreflightBatchProcessingMs = 10 * 60_000;
export const preflightBatchParentPipeDescriptor = 4;
export const preflightBatchWatchdogPollMs = 50;
