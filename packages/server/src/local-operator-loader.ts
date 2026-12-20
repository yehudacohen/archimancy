export async function resolve(specifier: string, context: object, nextResolve: (specifier: string, context: object) => Promise<unknown>): Promise<unknown> {
  if (specifier === 'archimancy:handler/kubernetes') return { url: 'archimancy-local:handler-kubernetes', shortCircuit: true };
  if (specifier === 'archimancy:handler/capabilities') return { url: 'archimancy-local:handler-capabilities', shortCircuit: true };
  return nextResolve(specifier, context);
}

export async function load(url: string, context: object, nextLoad: (url: string, context: object) => Promise<unknown>): Promise<unknown> {
  if (url === 'archimancy-local:handler-kubernetes') return bridgeModule('kubernetesRead');
  if (url === 'archimancy-local:handler-capabilities') return bridgeModule('capabilityRequest');
  return nextLoad(url, context);
}

function bridgeModule(name: 'kubernetesRead' | 'capabilityRequest'): object {
  return {
    format: 'module',
    shortCircuit: true,
    source: `const bridge = globalThis[Symbol.for('archimancy.localOperatorHost')];
if (!bridge || typeof bridge.${name} !== 'function') throw new Error('Archimancy local operator host bridge is unavailable.');
export const ${name} = (request) => bridge.${name}(request);`,
  };
}
