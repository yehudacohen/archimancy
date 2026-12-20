export interface DiagnosticScopeManifest {
  readonly directory: string;
  readonly manifest: { readonly name?: string };
}
export function parseDiagnosticPackageScope(
  args: readonly string[],
  diagnosticsOnly: boolean,
  prefix: string | undefined,
  manifests: readonly DiagnosticScopeManifest[],
): string | undefined;
export function diagnosticSourceWithinScope(path: string, scope: string | undefined): boolean;
export function assertDiagnosticPrefixScope(
  oldDiagnostics: readonly unknown[],
  prefix: string | undefined,
  scope: string,
): void;
