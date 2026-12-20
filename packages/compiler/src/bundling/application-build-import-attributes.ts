/** @internal Only supported empty import-attribute DATA. No coercion/hooks,
 * parser defaults, Source/body authority or complete witness are inferred. */
import { isProxy } from 'node:util/types';
export function hasEmptyApplicationBuildImportAttributes(value: unknown): boolean {
  return !!value && typeof value === 'object' && !isProxy(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).length === 0;
}
