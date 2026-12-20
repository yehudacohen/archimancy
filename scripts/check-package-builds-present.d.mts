/** The package manifest entries under `directories` whose build output is missing, relative to `root`. */
export function missingPackageBuilds(root: string, directories?: readonly string[]): string[];
