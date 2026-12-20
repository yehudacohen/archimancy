import type { ApplicationOperationCatalog } from '@archimancy/core';

export interface InternalCatalogCacheControl {
  readonly retainOnlyActive: (application: string, activeCatalog?: ApplicationOperationCatalog) => void;
  readonly cachedRevisions: (application: string) => readonly string[];
}

const controls = new WeakMap<object, InternalCatalogCacheControl>();

export function registerCatalogCacheControl(
  target: object,
  control: InternalCatalogCacheControl,
): void {
  controls.set(target, control);
}

export function retainOnlyActiveCachedCatalog(
  target: object,
  application: string,
  activeCatalog?: ApplicationOperationCatalog,
): void {
  controls.get(target)?.retainOnlyActive(application, activeCatalog);
}

export function cachedCatalogRevisions(
  target: object,
  application: string,
): readonly string[] {
  return controls.get(target)?.cachedRevisions(application) ?? [];
}
