import { expect, it } from 'vitest';
import { applicationConfigurationSecretReason, assertApplicationConfigurationSetting, isApplicationConfigurationSecretRefusal,
  isApplicationPostgresRoleName, isApplicationSecretName, looksLikeApplicationSecretValue } from '../src/index.js';

it('classifies secret names by contained secret words, ignoring case and separators', () => {
  for (const name of ['NEUTRAL_TOKEN', 'neutral-client-secret', 'NEUTRAL_PASSWORD', 'NEUTRAL_API_KEY', 'NEUTRAL_TOKEN_URL', 'NEUTRAL_ACCESS_KEY_ID']) {
    expect(isApplicationSecretName(name)).toBe(true);
  }
  for (const name of ['NEUTRAL_ISSUER', 'NEUTRAL_PUBLISHABLE_KEY', 'NEUTRAL_KEY_PREFIX', 'NEUTRAL_POOL']) expect(isApplicationSecretName(name)).toBe(false);
});

it('classifies credential-shaped and generated-looking values, not ordinary words or URLs', () => {
  for (const value of ['ghp_neutralneutralneutralneutral', 'AKIANEUTRALNEUTRAL12', 'Neutral1-Neutral2-Neutral3-Neutral4']) {
    expect(looksLikeApplicationSecretValue(value)).toBe(true);
  }
  for (const value of ['rivet', 'actors', 'neutral-namespace', '[]']) expect(looksLikeApplicationSecretValue(value)).toBe(false);
});

it('refuses a secret declared as configuration by name, value or credential-bearing URL, without echoing the value', () => {
  expect(applicationConfigurationSecretReason('NEUTRAL_ENGINE', 'rivet')).toBeUndefined();
  expect(applicationConfigurationSecretReason('NEUTRAL_ISSUER', 'https://Neutral.example/Realm-1/Path_2', 'url')).toBeUndefined();
  expect(applicationConfigurationSecretReason('NEUTRAL_PORT', 'Neutral1-Neutral2-Neutral3-Neutral4', 'integer')).toBeUndefined();
  expect(applicationConfigurationSecretReason('NEUTRAL_ISSUER', 'https://user:neutral-pass@neutral.example/', 'url')).toBe('its URL carries credentials');
  expect(applicationConfigurationSecretReason('NEUTRAL_ISSUER', 'https://ghp_neutralneutralneutralneutral@neutral.example/')).toBe('its URL carries credentials');
  expect(applicationConfigurationSecretReason('NEUTRAL_ISSUER', 'https://neutral.example/?key=neutral-value', 'url'))
    .toBe('its URL carries a query or fragment, where credentials travel');
  // An untyped literal is not a declared URL: its query is ordinary text.
  expect(applicationConfigurationSecretReason('NEUTRAL_LINK', 'https://neutral.example/?page=2')).toBeUndefined();
  let refusal: unknown;
  try { assertApplicationConfigurationSetting('neutral-member', 'NEUTRAL_MODE', 'sk-neutralneutralneutralneutral'); }
  catch (error) { refusal = error; }
  expect(isApplicationConfigurationSecretRefusal(refusal)).toBe(true);
  expect(String(refusal)).toContain("CONFIGURATION_SECRET_SETTING: neutral-member NEUTRAL_MODE: its value looks like a secret");
  expect(String(refusal)).toContain("secret.env('NEUTRAL_MODE')");
  expect(String(refusal)).not.toContain('sk-neutral');
});

it('judges a provider-generated value by name and credential shape, never by its generated look', () => {
  const generated = JSON.stringify({ definition: { id: 'neutral-decision.v1', digest: 'Neutral1-Neutral2-Neutral3-Neutral4' } });
  for (const value of [generated, 'Neutral1-Neutral2-Neutral3-Neutral4']) {
    expect(applicationConfigurationSecretReason('NEUTRAL_DESCRIPTOR', value)).toBe('its value looks like a secret');
    expect(applicationConfigurationSecretReason('NEUTRAL_DESCRIPTOR', value, undefined, 'declared')).toBe('its value looks like a secret');
    expect(applicationConfigurationSecretReason('NEUTRAL_DESCRIPTOR', value, undefined, 'provider-bound')).toBeUndefined();
  }
  expect(applicationConfigurationSecretReason('NEUTRAL_MODE', 'sk-neutralneutralneutralneutral', undefined, 'provider-bound'))
    .toBe('its value looks like a secret');
  expect(applicationConfigurationSecretReason('NEUTRAL_TOKEN', 'rivet', undefined, 'provider-bound')).toBe('its name says it holds a secret');
  expect(applicationConfigurationSecretReason('NEUTRAL_ORIGIN', 'https://neutral:pass@neutral.example/', undefined, 'provider-bound'))
    .toBe('its URL carries credentials');
});

it('recognises only framework-issued Postgres role names', () => {
  expect(isApplicationPostgresRoleName('archimancy_runtime')).toBe(true);
  expect(isApplicationPostgresRoleName('archimancy_w_' + 'a'.repeat(24))).toBe(true);
  expect(isApplicationPostgresRoleName('archimancy_r_' + 'b'.repeat(20))).toBe(true);
  for (const name of ['postgres', 'neutral-token', 'archimancy_w_short', 'ARCHIMANCY_RUNTIME']) expect(isApplicationPostgresRoleName(name)).toBe(false);
});
