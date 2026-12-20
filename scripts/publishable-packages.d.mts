export const privateWorkspacePackageNames: readonly string[];
export const privateWorkspacePackageDirectories: readonly string[];
export const privateWorkspacePackageManifestPaths: readonly string[];

export const publishablePackageNames: readonly string[];
export const publishablePackageDirectories: readonly string[];
export const publishablePackageManifestPaths: readonly string[];
export const publishOrderDirectories: readonly string[];

export const publicPackageNames: readonly string[];
export const publicPackageDirectories: readonly string[];
export const publicPackageManifestPaths: readonly string[];
export const publicPublishOrderDirectories: readonly string[];

export function assertPublishablePackageOrder(names: readonly string[], order: readonly string[]): void;
export function publishablePackageArchiveFilename(packageName: string, version: string): string;
export function assertPublicPublicationExcludesPrivatePackages(
  packageDirectories: readonly string[],
  options?: {
    readonly root?: string;
    readonly privatePackageDirectories?: readonly string[];
    readonly privatePackageNames?: readonly string[];
    readonly readManifest?: (directory: string) => Promise<Readonly<Record<string, unknown>>>;
  },
): Promise<void>;
export function assertPublicRepoExportExcludesPrivatePaths(
  exportedPaths: readonly string[],
  privateDirectories?: readonly string[],
): void;
