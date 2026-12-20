import { expect, it } from 'vitest';
import { localProcessMemberReplacement } from '@archimancy/archimancy';
import { localDevelopmentDefaultMemberReplacement, localDevelopmentDefaultMemberUpdate, localDevelopmentMemberSelection }
  from '../src/pipeline/local-development-member-selection.js';

it('selects Biomancy for Local development, as a default, when the profile names no member replacement', () => {
  expect(localDevelopmentMemberSelection({})).toEqual({
    memberReplacement: { specifier: '@archimancy/biomancy/member-slot', export: 'localMemberSlotProvider' },
    memberUpdate: { specifier: '@archimancy/biomancy/member-update', export: 'localMemberUpdate' },
    origin: 'default',
  });
  expect(localDevelopmentMemberSelection({}).memberReplacement).toBe(localDevelopmentDefaultMemberReplacement);
  expect(localDevelopmentMemberSelection({}).memberUpdate).toBe(localDevelopmentDefaultMemberUpdate);
});

it('keeps exactly the profile pair, as an explicit choice, when the profile names its own member replacement', () => {
  const memberReplacement = { specifier: 'neutral-slots', export: 'slots' }, memberUpdate = { specifier: 'neutral-update', export: 'update' };
  expect(localDevelopmentMemberSelection({ memberReplacement, memberUpdate })).toEqual({ memberReplacement, memberUpdate, origin: 'profile' });
  expect(localDevelopmentMemberSelection({ memberReplacement })).toEqual({ memberReplacement, origin: 'profile' });
});

it('opts out to process replacement: the opt-out has no member update, so no in-place channel is selected', () => {
  const selected = localDevelopmentMemberSelection({ memberReplacement: localProcessMemberReplacement });
  expect(selected).toEqual({ memberReplacement: localProcessMemberReplacement, origin: 'profile' });
  expect(selected).not.toHaveProperty('memberUpdate');
});
