import { join } from 'node:path';
import { kubernetesDnsLabelName } from '../kubernetes-naming.js';

export function kubernetesName(value: string): string {
  // Reactive identities become Deployments, Services, ServiceAccounts, and
  // container names. Use their shared DNS-label subset rather than the more
  // permissive DNS-subdomain grammar (which admits dots that Services and
  // containers reject).
  return kubernetesDnsLabelName(value, { fallback: 'app', hashLength: 8 });
}


/** Shared physical query-context path; no placement/authority decision. */
export function queryGatewayArtifactDirectory(outDir: string, applicationName: string, gatewayName: string): string {
  return join(outDir, kubernetesName(`${applicationName}-${gatewayName}`));
}
