// An explicitly partial source traversal; full inventory generation remains authoritative.
export function parseDiagnosticPackageScope(args, diagnosticsOnly, prefix, manifests) {
  const positions = args.flatMap((value, i) => value === '--diagnostic-package' ? [i] : []);
  if (positions.length === 0) return undefined;
  if (positions.length !== 1 || !diagnosticsOnly || !prefix) throw new Error('PUBLIC_DIAGNOSTIC_PACKAGE_SCOPE_INVALID');
  const name = args[positions[0] + 1];
  if (typeof name !== 'string' || name.startsWith('--')) throw new Error('PUBLIC_DIAGNOSTIC_PACKAGE_SCOPE_INVALID');
  const rows = manifests.filter(row => row.manifest.name === name);
  if (rows.length !== 1 || !/^packages\/[a-z0-9][a-z0-9-]*$/u.test(rows[0].directory)) throw new Error('PUBLIC_DIAGNOSTIC_PACKAGE_SCOPE_INVALID');
  return rows[0].directory;
}
export function diagnosticSourceWithinScope(path, scope) {
  return scope === undefined || (typeof path === 'string' && path.startsWith(scope + '/'));
}
export function assertDiagnosticPrefixScope(oldDiagnostics, prefix, scope) {
  if (typeof prefix !== 'string' || !prefix || typeof scope !== 'string') throw new Error('PUBLIC_DIAGNOSTIC_PACKAGE_SCOPE_INVALID');
  for (const row of oldDiagnostics) {
    if (!row || typeof row !== 'object' || typeof row.code !== 'string') throw new Error('PUBLIC_DIAGNOSTIC_PACKAGE_SCOPE_INVALID');
    if (!row.code.startsWith(prefix)) continue;
    if (!Array.isArray(row.sources) || row.sources.length === 0 || row.sources.some(source => !diagnosticSourceWithinScope(source, scope))) {
      throw new Error('PUBLIC_DIAGNOSTIC_PACKAGE_SCOPE_CONFLICT');
    }
  }
}
