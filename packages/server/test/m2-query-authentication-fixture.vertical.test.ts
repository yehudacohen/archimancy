// Runs only the authored fixture callback and in-process declarations. No
// discovery, emitted artifact, request admission, database or native process.
import { expect, it } from 'vitest';
import { authenticateM2Fixture } from './fixtures/m2-authenticated-query-application.js';

it('requires the explicit neutral fixture identity and returns provider evidence, never an admitted principal', async () => {
  for (const header of [undefined, '', 'other-user']) {
    const request = new Request('http://fixture.invalid', { headers: header === undefined ? {} : { 'x-native-test-identity': header } });
    expect(await authenticateM2Fixture(request)).toBeUndefined();
  }
  const evidence = await authenticateM2Fixture(new Request('http://fixture.invalid', { headers: { 'x-native-test-identity': 'neutral-user' } }));
  expect(evidence).toMatchObject({ kind: 'provider-identity-evidence', principal: { audience: ['native-m2-query'],
    identity: { subject: 'neutral-user' } }, trustedContext: { workspace: 'neutral-workspace' } });
  expect(evidence?.principal).not.toHaveProperty('catalogRevision');
  expect(evidence?.principal).not.toHaveProperty('authorityRevision');
});
