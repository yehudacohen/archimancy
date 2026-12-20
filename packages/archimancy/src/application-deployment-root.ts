// The package root's deployment surface: re-exports the TypeKro adapter with
// zero top-level side effects. A build that selects the `archimancy-satellite`
// export condition resolves application-deployment-satellite-root.ts instead.
export * from './typekro.js';
export { typeKro } from './typekro.js';
