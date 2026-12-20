import type { ApplicationTypeKroDeclaration } from '@archimancy/deployment-typekro';

/** Split generated direct declarations at the database migration boundary. */
export function splitEksProductMigrations(declarations: readonly ApplicationTypeKroDeclaration[]) {
  const migrationIds = new Set(declarations.filter(isMigration).map(({ id }) => id));
  const migrations: ApplicationTypeKroDeclaration[] = [];
  const workloads: ApplicationTypeKroDeclaration[] = [];
  for (const declaration of declarations) {
    if (migrationIds.has(declaration.id)) {
      const prerequisites = [...declaration.dependsOn, ...(declaration.schedulingDependsOn ?? []), ...(declaration.orderingOnlyDependsOn ?? [])];
      if (prerequisites.some(id => !migrationIds.has(id))) {
        throw new Error(`PRODUCT_MIGRATION_ORDER_UNSUPPORTED: migration ${declaration.id} depends on a workload in its group.`);
      }
      migrations.push({
        ...declaration,
        props: { ...declaration.props, options: { ...declaration.props.options, waitForReady: true, timeout: 16 * 60_000 } },
      });
      continue;
    }
    if (declaration.dependsOn.some(id => migrationIds.has(id))) {
      throw new Error(`PRODUCT_MIGRATION_ORDER_UNSUPPORTED: ${declaration.id} reads a migration Job output.`);
    }
    workloads.push({
      ...declaration,
      ...(declaration.schedulingDependsOn ? { schedulingDependsOn: declaration.schedulingDependsOn.filter(id => !migrationIds.has(id)) } : {}),
      ...(declaration.orderingOnlyDependsOn ? { orderingOnlyDependsOn: declaration.orderingOnlyDependsOn.filter(id => !migrationIds.has(id)) } : {}),
    });
  }
  return { migrations, workloads };
}

function isMigration({ props: { resource } }: ApplicationTypeKroDeclaration): boolean {
  return resource.apiVersion === 'batch/v1' && resource.kind === 'Job'
    && resource.metadata?.labels?.['app.kubernetes.io/component'] === 'migration'
    && typeof resource.metadata?.annotations?.['archimancy.com/migration-digest'] === 'string';
}
