import type { rename, rm } from 'node:fs/promises';
export interface PublishableBuildFileOperations {
  readonly rename?: typeof rename;
  readonly rm?: typeof rm;
}
export function buildPublishablePackages(options?: {
  readonly root?: string;
  readonly packageName?: string;
  readonly fileOperations?: PublishableBuildFileOperations;
}): Promise<void>;
export function replaceDirectoryAtomically(destination: string, staged: string, backup: string,
  operations?: PublishableBuildFileOperations): Promise<void>;
export class DirectoryReplacementCustodyError extends Error {
  constructor(message: string, options?: ErrorOptions);
}
export function parseBuildArguments(args: readonly string[]): { readonly packageName?: string };
