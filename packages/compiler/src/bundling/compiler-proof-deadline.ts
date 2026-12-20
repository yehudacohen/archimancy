export const defaultCompilerProofDeadlineMs = 30_000;

export function isCompilerProofDeadlineMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 120_000;
}
