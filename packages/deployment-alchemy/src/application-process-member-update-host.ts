import {
  applicationLocalMemberUpdateRegistration, bindApplicationLocalMemberUpdateWorker, createApplicationMemberSlot,
  type ApplicationMemberDefinition, type ApplicationMemberSlot, type ApplicationMemberSlotProvider,
} from '@archimancy/runtime/member-slot';

/**
 * Worker host preload, loaded with `--import` only for a Local development
 * worker selected for in-place member updates. It imports the profile's
 * selected member slot provider (named in this module's URL), constructs the
 * member slots the generated program registers, and owns the inherited update
 * descriptor. No provider or receiver code enters a member or callback module.
 */
const selection = new URL(import.meta.url).searchParams;
const specifier = selection.get('provider'), exportName = selection.get('export');
if (!specifier || !exportName) throw new Error('LOCAL_DEV_MEMBER_PROCESS_SELECTION_INVALID');
// static-import-exception: the profile selects this provider package at runtime.
const module: unknown = await import(specifier);
const selected: unknown = module && typeof module === 'object' ? Object.getOwnPropertyDescriptor(module, exportName)?.value : undefined;
if (!selected || typeof selected !== 'object' || typeof Reflect.get(selected, 'create') !== 'function') {
  throw new Error('LOCAL_DEV_MEMBER_SLOT_PROVIDER_INVALID');
}
// typecast: shape checked above; the selected provider's own types are structural.
const provider = selected as ApplicationMemberSlotProvider<object>;

type Definition = ApplicationMemberDefinition<unknown> & { readonly bindings: readonly unknown[]; readonly bindingNames: readonly string[] };
let registered = false;
Object.defineProperty(globalThis, Symbol.for(applicationLocalMemberUpdateRegistration), {
  value: Object.freeze((definitions: unknown): ReadonlyMap<string, ApplicationMemberSlot<unknown, object>> | undefined => {
    if (registered || !(definitions instanceof Map)) return undefined;
    registered = true;
    const slots = new Map<string, ApplicationMemberSlot<unknown, object>>();
    const members = new Map<string, { readonly slot: ApplicationMemberSlot<unknown, object>; readonly bindings: readonly unknown[]; readonly bindingNames: readonly string[]; readonly compatibilityId: string }>();
    for (const [id, value] of definitions) {
      if (typeof id !== 'string' || !value || typeof value !== 'object' || !Array.isArray(Reflect.get(value, 'bindings'))
        || !Array.isArray(Reflect.get(value, 'bindingNames'))) continue;
      // typecast: the generated program's own member definition, checked above for its bindings.
      const definition = value as Definition;
      const slot = createApplicationMemberSlot(definition, provider);
      slots.set(id, slot);
      members.set(id, Object.freeze({ slot, bindings: definition.bindings, bindingNames: definition.bindingNames, compatibilityId: definition.compatibilityId }));
    }
    bindApplicationLocalMemberUpdateWorker(provider, members);
    return slots;
  }),
  configurable: false, enumerable: false, writable: false,
});
