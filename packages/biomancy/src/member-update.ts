/**
 * Stack side of in-place Local member replacement: Biomancy's
 * `Biomancy.MemberUpdate` Alchemy resource, declared in the Local stack's own
 * apply and scope. The Local profile's `memberUpdate` reference selects
 * `localMemberUpdate`.
 */
import type { ApplicationLocalMemberUpdate, ApplicationLocalMemberUpdateHandle } from '@archimancy/runtime/member-slot';
import { memberUpdate, memberUpdateProvider } from 'biomancy/member-update';
import type * as Scope from 'effect/Scope';

/** The live handle lookup the Local stack supplies; handles never enter state. */
export interface LocalMemberUpdateHandles {
  get(workerId: string): ApplicationLocalMemberUpdateHandle | undefined;
}

/**
 * Implements Archimancy's `ApplicationLocalMemberUpdateResourceProvider`.
 * Ordinary outcomes (`stale`, `restart-required`) are resource output with a
 * short `detail`; only invalid properties, interruption, scope closure and a
 * rejected delivery fail the apply.
 */
export interface LocalMemberUpdateResource {
  provider(handles: LocalMemberUpdateHandles): ReturnType<typeof memberUpdateProvider>;
  declare(id: string, update: ApplicationLocalMemberUpdate, options: { readonly scope: Scope.Scope }): ReturnType<typeof memberUpdate>;
}

export const localMemberUpdate: LocalMemberUpdateResource = Object.freeze({
  provider(handles: LocalMemberUpdateHandles) {
    return memberUpdateProvider(handles);
  },
  declare(id: string, update: ApplicationLocalMemberUpdate, options: { readonly scope: Scope.Scope }) {
    return memberUpdate(id, update, { scope: options.scope });
  },
});
