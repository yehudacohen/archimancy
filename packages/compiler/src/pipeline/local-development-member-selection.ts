import type { ApplicationMemberSlotProviderReference } from '@archimancy/core';

/** Local development's default in-place member replacement: Biomancy, through
 * `@archimancy/biomancy`. Other deployment targets never read these. */
export const localDevelopmentDefaultMemberReplacement: ApplicationMemberSlotProviderReference = Object.freeze({
  specifier: '@archimancy/biomancy/member-slot', export: 'localMemberSlotProvider',
});
export const localDevelopmentDefaultMemberUpdate: ApplicationMemberSlotProviderReference = Object.freeze({
  specifier: '@archimancy/biomancy/member-update', export: 'localMemberUpdate',
});

export interface LocalDevelopmentMemberSelection {
  readonly memberReplacement?: ApplicationMemberSlotProviderReference;
  readonly memberUpdate?: ApplicationMemberSlotProviderReference;
  /** `default` falls back to process replacement on an ineligible worker; `profile` refuses it. */
  readonly origin: 'default' | 'profile';
}

/**
 * The member selection a Local development root uses. A profile that names
 * its own `memberReplacement` keeps exactly its own pair; without a
 * `memberUpdate` (for example `localProcessMemberReplacement`) there is no
 * in-place channel and edits replace the process. Otherwise Biomancy is
 * selected for both.
 */
export function localDevelopmentMemberSelection(profile: {
  readonly memberReplacement?: ApplicationMemberSlotProviderReference;
  readonly memberUpdate?: ApplicationMemberSlotProviderReference;
}): LocalDevelopmentMemberSelection {
  if (profile.memberReplacement) {
    return Object.freeze({ memberReplacement: profile.memberReplacement,
      ...(profile.memberUpdate ? { memberUpdate: profile.memberUpdate } : {}), origin: 'profile' });
  }
  return Object.freeze({ memberReplacement: localDevelopmentDefaultMemberReplacement,
    memberUpdate: localDevelopmentDefaultMemberUpdate, origin: 'default' });
}
