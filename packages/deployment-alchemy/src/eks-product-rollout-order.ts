import type { ApplicationTypeKroDeclaration } from '@archimancy/deployment-typekro';

/** How long a backend serving Deployment must finish rolling before web/SSR hosts roll. */
export const BACKEND_ROLLOUT_READINESS_TIMEOUT_MS = 15 * 60_000;

/**
 * Compiler-emitted `app.kubernetes.io/component` labels for synchronous/serving
 * backend Deployments that web/SSR hosts depend on at request time.
 *
 * Asynchronous background workers (`reactive-worker`, `workflow-worker`,
 * `lakehouse-publisher`) are intentionally excluded so a slow background loop
 * cannot block web/SSR availability rollouts.
 */
export const BACKEND_SERVING_COMPONENTS: ReadonlySet<string> = new Set([
  'query-gateway',
  'typed-http',
  'mcp-server',
  'ai-agent',
  'command-processor',
  'job-controller',
  'managed-model-operator',
]);

function resourceMeta(declaration: ApplicationTypeKroDeclaration) {
  const { resource } = declaration.props;
  return {
    apiVersion: resource.apiVersion,
    kind: resource.kind,
    labels: resource.metadata?.labels,
    annotations: resource.metadata?.annotations,
  };
}

/** True when the declaration is a Kubernetes web/SSR `application-host` Deployment. */
export function isWebHostDeployment(declaration: ApplicationTypeKroDeclaration): boolean {
  const meta = resourceMeta(declaration);
  if (meta.apiVersion !== 'apps/v1' || meta.kind !== 'Deployment') return false;
  return (
    meta.labels?.['app.kubernetes.io/component'] === 'application-host'
    || typeof meta.annotations?.['archimancy.com/web-artifact-digest'] === 'string'
  );
}

/** True when the declaration is a backend query/read/API/authority serving Deployment. */
export function isBackendServingDeployment(declaration: ApplicationTypeKroDeclaration): boolean {
  const meta = resourceMeta(declaration);
  if (meta.apiVersion !== 'apps/v1' || meta.kind !== 'Deployment') return false;
  if (isWebHostDeployment(declaration)) return false;
  const component = meta.labels?.['app.kubernetes.io/component'];
  return typeof component === 'string' && BACKEND_SERVING_COMPONENTS.has(component);
}

/**
 * Enforce backend-before-web rollout ordering within a `kubernetes.application`
 * declaration group so web/SSR Deployments (`application-host`) wait for their
 * upstream backend query/read/authority Deployments to finish rolling and reach
 * `Ready` before starting their own rollout.
 *
 * Uses TypeKro/Alchemy's additive `orderingOnlyDependsOn` barrier (no change to
 * canonical `dependsOn` / `schedulingDependsOn` edges) and sets
 * `waitForReady: true` with at least `BACKEND_ROLLOUT_READINESS_TIMEOUT_MS` on
 * each backend Deployment that gates at least one web/SSR host.
 *
 * Skips any edge that would join declarations already sharing a canonical
 * component or introduce a dependency cycle.
 */
export function orderBackendBeforeWebWorkloads(
  declarations: readonly ApplicationTypeKroDeclaration[],
): readonly ApplicationTypeKroDeclaration[] {
  const webIds = new Set(declarations.filter(isWebHostDeployment).map(({ id }) => id));
  const backendIds = new Set(declarations.filter(isBackendServingDeployment).map(({ id }) => id));
  if (webIds.size === 0 || backendIds.size === 0) return declarations;

  const byId = new Map(declarations.map((declaration) => [declaration.id, declaration]));

  // Compute canonical connected components (same logic as `typeKroMaterializationComponents`)
  // so we never add an intra-component ordering-only edge that would be ignored.
  const adjacent = new Map<string, Set<string>>();
  for (const declaration of declarations) {
    if (!adjacent.has(declaration.id)) adjacent.set(declaration.id, new Set());
    for (const dep of [...declaration.dependsOn, ...(declaration.schedulingDependsOn ?? [])]) {
      if (!byId.has(dep)) continue;
      adjacent.get(declaration.id)?.add(dep);
      if (!adjacent.has(dep)) adjacent.set(dep, new Set());
      adjacent.get(dep)?.add(declaration.id);
    }
  }
  const componentOf = new Map<string, number>();
  let nextComponent = 0;
  for (const declaration of declarations) {
    if (componentOf.has(declaration.id)) continue;
    const comp = nextComponent++;
    const stack = [declaration.id];
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current || componentOf.has(current)) continue;
      componentOf.set(current, comp);
      for (const neighbor of adjacent.get(current) ?? []) stack.push(neighbor);
    }
  }

  // Track directed prerequisite edges over the canonical component DAG (matching
  // `typeKroMaterializationComponents`) so ordering-only barriers never create a
  // cross-component cycle (for example `C1={web1, backend1}`, `C2={web2, backend2}`).
  const componentPrerequisites = new Map<number, Set<number>>();
  for (let comp = 0; comp < nextComponent; comp++) {
    componentPrerequisites.set(comp, new Set());
  }
  for (const declaration of declarations) {
    const targetComp = componentOf.get(declaration.id);
    if (targetComp === undefined) continue;
    for (const dep of declaration.orderingOnlyDependsOn ?? []) {
      if (!byId.has(dep)) continue;
      const sourceComp = componentOf.get(dep);
      if (sourceComp === undefined || sourceComp === targetComp) continue;
      componentPrerequisites.get(targetComp)?.add(sourceComp);
    }
  }
  const componentReaches = (fromComp: number, targetComp: number): boolean => {
    const visited = new Set<number>();
    const stack = [fromComp];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined || visited.has(current)) continue;
      if (current === targetComp) return true;
      visited.add(current);
      for (const prereq of componentPrerequisites.get(current) ?? []) stack.push(prereq);
    }
    return false;
  };

  // Compute which backend Deployments gate each web host Deployment.
  const extraPrerequisites = new Map<string, Set<string>>();
  const gatedBackendIds = new Set<string>();
  const sortedBackendIds = [...backendIds].sort();
  for (const webId of [...webIds].sort()) {
    const webComponent = componentOf.get(webId);
    if (webComponent === undefined) continue;
    for (const backendId of sortedBackendIds) {
      const backendComponent = componentOf.get(backendId);
      if (backendComponent === undefined || backendComponent === webComponent) continue;
      // Do not introduce a component-level cycle if the backend's canonical component
      // already depends (directly or transitively) on the web host's canonical component.
      if (componentReaches(backendComponent, webComponent)) continue;
      let added = extraPrerequisites.get(webId);
      if (!added) {
        added = new Set();
        extraPrerequisites.set(webId, added);
      }
      added.add(backendId);
      componentPrerequisites.get(webComponent)?.add(backendComponent);
      gatedBackendIds.add(backendId);
    }
  }

  if (gatedBackendIds.size === 0) return declarations;

  return declarations.map((declaration) => {
    if (gatedBackendIds.has(declaration.id)) {
      return {
        ...declaration,
        props: {
          ...declaration.props,
          options: {
            ...declaration.props.options,
            waitForReady: true,
            timeout: Math.max(
              declaration.props.options?.timeout ?? 0,
              BACKEND_ROLLOUT_READINESS_TIMEOUT_MS,
            ),
          },
        },
      };
    }
    const added = extraPrerequisites.get(declaration.id);
    if (!added || added.size === 0) return declaration;
    const merged = [...new Set([...(declaration.orderingOnlyDependsOn ?? []), ...added])].sort();
    return {
      ...declaration,
      orderingOnlyDependsOn: merged,
    };
  });
}
