export function dispatcherProgram(operatorSource: string, hasCapabilities: boolean, hasKubernetesRead: boolean, capturedImports: readonly string[] = []): string {
  return `${capturedImports.join('\n')}${capturedImports.length > 0 ? '\n' : ''}${hasCapabilities ? "import { capabilityRequest } from 'archimancy:handler/capabilities';\n" : ''}${hasKubernetesRead ? "import { kubernetesRead } from 'archimancy:handler/kubernetes';\nimport { installApplicationKubernetesCapabilityWitHost } from '@archimancy/archimancy/kubernetes-cluster-wit-runtime';\n" : ''}
import { dispatchOperatorHandler } from '@archimancy/sdk';

const selectedExport = { definition: ${operatorSource} };
${hasKubernetesRead ? 'installApplicationKubernetesCapabilityWitHost(kubernetesRead);\n' : ''}

export async function handle(inputJson: string): Promise<string> {
  try {
    return await dispatchOperatorHandler(selectedExport.definition, inputJson${hasCapabilities || hasKubernetesRead ? `, {${hasCapabilities ? ' capabilityRequest,' : ''}${hasKubernetesRead ? ' kubernetesRead' : ''} }` : ''});
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'Handler threw an unknown error.';
    const stack = cause instanceof Error ? cause.stack : undefined;
    throw (stack && !stack.includes(message) ? message + '\\n' + stack : (stack ?? message));
  }
}
`;
}
