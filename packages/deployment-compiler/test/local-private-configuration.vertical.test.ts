// Neutral private configuration proof controls; no constructor/provider/worker effects.
import { expect, it } from 'vitest';
import { app, config, defineApplicationCapabilityImplementation, defineApplicationProviderRuntime, IdentityProvider } from '../../archimancy/src/index.js';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { applicationLocalPrivateConfigurationSlots, resolveApplicationLocalPrivateConfiguration,
  validateApplicationLocalPrivateConfiguration } from '../src/local-private-configuration.js';

function fixture(defaults = false, retriesDefault = 0) {
  const accepts = IdentityProvider.accepts;
  if (!accepts) throw new Error('Missing owning identity accepts guard');
  const application = app('neutral-private-configuration');
  const runtime = defineApplicationProviderRuntime(IdentityProvider, {
    implementation: 'neutral-private-configuration', validate: accepts,
    configuration: { endpoint: config.env.url('NEUTRAL_ENDPOINT'), prefix: config.env('NEUTRAL_PREFIX'),
      retries: defaults ? config.env.integer('NEUTRAL_RETRIES', { default: retriesDefault }) : config.env.integer('NEUTRAL_RETRIES'),
      secure: defaults ? config.env.boolean('NEUTRAL_SECURE', { default: false }) : config.env.boolean('NEUTRAL_SECURE') },
    construct: async configuration => {
      // Owning mapped types must expose actual generated hydration types, not
      // URL binding types or an indiscriminate scalar union at every alias.
      const endpoint: string = configuration.configuration.endpoint;
      const prefix: string = configuration.configuration.prefix;
      const retries: number = configuration.configuration.retries;
      const secure: boolean = configuration.configuration.secure;
      void endpoint; void prefix; void retries; void secure;
      throw new Error('Authoring must never execute this private constructor');
    },
  });
  const implementation = defineApplicationCapabilityImplementation(IdentityProvider, {
    provider: { package: 'neutral-private-configuration', export: 'Identity', version: '1' },
    runtimeAdapter: 'neutral-private-configuration', readiness: 'neutral.readiness', migration: 'neutral.migration',
    lifecycle: 'external', maturity: 'beta', evidence: ['neutral-authoring-only'], configuration: { policy: 'fixture-only' }, value: runtime,
  });
  application.profile('local', profile => profile.provide(IdentityProvider, implementation));
  const selected = application.implementationPlan('local').implementations[0];
  if (!selected?.privateRuntime) throw new Error('Missing genuinely selected private configuration');
  return { selected, runtime: selected.privateRuntime,
    values: { NEUTRAL_ENDPOINT: 'https://identity.example.invalid/', NEUTRAL_PREFIX: '/fixture', NEUTRAL_RETRIES: '0', NEUTRAL_SECURE: 'false' } };
}

it('resolves exact typed sources for a genuine parameter-only root without executing its constructor', () => {
  const f = fixture(), proof = resolveApplicationLocalPrivateConfiguration(f.selected, f.values);
  if (!proof) throw new Error('Missing genuine resolved slots');
  expect(proof.slots.map(slot => [slot.alias, slot.reference, slot.valueType, slot.value])).toEqual([
    ['endpoint', 'NEUTRAL_ENDPOINT', 'url', 'https://identity.example.invalid/'], ['prefix', 'NEUTRAL_PREFIX', 'string', '/fixture'],
    ['retries', 'NEUTRAL_RETRIES', 'integer', '0'], ['secure', 'NEUTRAL_SECURE', 'boolean', 'false'],
  ]);
  expect(validateApplicationLocalPrivateConfiguration(proof, f.selected.id, f.runtime)).toEqual(proof);
  expect(f.selected.configurationSources).toEqual(expect.arrayContaining([
    { kind: 'config', reference: 'NEUTRAL_ENDPOINT', required: true }, { kind: 'config', reference: 'NEUTRAL_SECURE', required: true },
  ]));
  expect(Object.isFrozen(proof.slots)).toBe(true);
  f.values.NEUTRAL_ENDPOINT = 'https://changed.example.invalid/';
  expect(proof.slots[0]?.value).toBe('https://identity.example.invalid/');
});

it('does not read inherited/accessor/ambient host values or manufacture a default', () => {
  const f = fixture(); let reads = 0;
  const accessor = { ...f.values };
  Object.defineProperty(accessor, 'NEUTRAL_ENDPOINT', { get() { reads++; return f.values.NEUTRAL_ENDPOINT; } });
  expect(() => resolveApplicationLocalPrivateConfiguration(f.selected, accessor)).toThrow('SOURCE_UNRESOLVED');
  expect(reads).toBe(0);
  expect(() => resolveApplicationLocalPrivateConfiguration(f.selected, Object.create(f.values))).toThrow('SOURCE_UNRESOLVED');
  expect(() => resolveApplicationLocalPrivateConfiguration(f.selected, {})).toThrow('SOURCE_UNRESOLVED');
});

it.each([['NEUTRAL_ENDPOINT', 'not-a-url'], ['NEUTRAL_RETRIES', '1.5'], ['NEUTRAL_SECURE', 'yes'], ['NEUTRAL_PREFIX', '']])
('refuses malformed required %s without exposing its value', (reference, value) => {
  const f = fixture();
  let error: unknown;
  try { resolveApplicationLocalPrivateConfiguration(f.selected, { ...f.values, [reference]: value }); } catch (cause) { error = cause; }
  expect(error).toHaveProperty('message', expect.stringContaining('SOURCE_UNRESOLVED'));
  if (value) expect(String(error)).not.toContain(value);
});

it('requires full exact alias/reference/type/runtime proof and rejects caller mutation', () => {
  const f = fixture(), proof = resolveApplicationLocalPrivateConfiguration(f.selected, f.values);
  if (!proof) throw new Error('Missing genuine proof');
  expect(() => validateApplicationLocalPrivateConfiguration({ ...proof, implementationId: 'foreign' }, f.selected.id, f.runtime))
    .toThrow('PROOF_MEMBER_MISMATCH');
  expect(() => validateApplicationLocalPrivateConfiguration({ ...proof, runtimeDigest: 'sha256:' + '0'.repeat(64) }, f.selected.id, f.runtime))
    .toThrow('RUNTIME_MISMATCH');
  for (const changed of [
    { ...proof, slots: proof.slots.slice(1) },
    { ...proof, slots: proof.slots.map((slot, index) => index ? slot : { ...slot, alias: 'foreign' }) },
    { ...proof, slots: proof.slots.map((slot, index) => index ? slot : { ...slot, reference: 'FOREIGN_REFERENCE' }) },
  ]) expect(() => validateApplicationLocalPrivateConfiguration(changed, f.selected.id, f.runtime)).toThrow('PROOF_INVALID');
});

it('resolves an optional source without a default to an absent slot and keeps the proof exact', () => {
  const f = fixture(), [endpoint, prefix, ...rest] = f.runtime.configuration ?? [];
  if (!endpoint || !prefix) throw new Error('Missing declared slots');
  const runtime = { ...f.runtime, configuration: [endpoint, { ...prefix, required: false }, ...rest] };
  const selected = { ...f.selected, privateRuntime: runtime };
  expect(applicationLocalPrivateConfigurationSlots(runtime).map(slot => slot.alias)).toEqual(['endpoint', 'prefix', 'retries', 'secure']);
  const { NEUTRAL_PREFIX: _omitted, ...withoutPrefix } = f.values;
  const absent = resolveApplicationLocalPrivateConfiguration(selected, withoutPrefix);
  if (!absent) throw new Error('Missing optional-absent proof');
  expect(absent.slots.map(slot => slot.alias)).toEqual(['endpoint', 'retries', 'secure']);
  expect(validateApplicationLocalPrivateConfiguration(absent, f.selected.id, runtime)).toEqual(absent);
  // An empty supplied string is the same as unset; a supplied value is kept and typed.
  expect(resolveApplicationLocalPrivateConfiguration(selected, { ...f.values, NEUTRAL_PREFIX: '' })?.slots).toEqual(absent.slots);
  const present = resolveApplicationLocalPrivateConfiguration(selected, f.values);
  expect(present?.slots.map(slot => slot.alias)).toEqual(['endpoint', 'prefix', 'retries', 'secure']);
  // Absence is allowed only for the declared optional source, never for a required one or a different one.
  const requiredAbsent = { ...absent, runtimeDigest: digestApplicationDeploymentValue(f.runtime), slots: absent.slots };
  expect(() => validateApplicationLocalPrivateConfiguration(requiredAbsent, f.selected.id, f.runtime)).toThrow('PROOF_INVALID');
  expect(() => validateApplicationLocalPrivateConfiguration({ ...absent, slots: absent.slots.slice(1) }, f.selected.id, runtime)).toThrow('PROOF_INVALID');
  // A mistyped optional value is still refused by name.
  expect(() => resolveApplicationLocalPrivateConfiguration({ ...f.selected, privateRuntime: { ...f.runtime,
    configuration: [endpoint, prefix, { ...(rest[0] ?? endpoint), required: false }, ...rest.slice(1)] } }, { ...f.values, NEUTRAL_RETRIES: '1.5' }))
    .toThrow('SOURCE_UNRESOLVED: ' + f.selected.id + ' NEUTRAL_RETRIES');
});

it('refuses a malformed default policy', () => {
  const f = fixture(), first = f.runtime.configuration?.[0];
  if (!first) throw new Error('Missing required slot');
  expect(() => applicationLocalPrivateConfigurationSlots({ ...f.runtime, configuration: [{ ...first, default: false }] }))
    .toThrow('DEFAULT_INVALID');
});

it.each(['PATH', 'NODE_OPTIONS', 'BUN_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES'])
('refuses process-control source %s before reading or projecting a supplied value', reference => {
  const f = fixture(), first = f.runtime.configuration?.[0];
  if (!first) throw new Error('Missing required slot');
  const runtime = { ...f.runtime, configuration: [{ ...first, reference }] };
  let reads = 0;
  const values = Object.defineProperty({}, reference, { get() { reads++; return 'must-not-read'; } });
  expect(() => resolveApplicationLocalPrivateConfiguration({ ...f.selected, privateRuntime: runtime }, values)).toThrow('SLOT_INVALID');
  expect(reads).toBe(0);
});


it('resolves genuine declared scalar defaults including false and zero without ambient fallback', () => {
  const f = fixture(true), explicit = { NEUTRAL_ENDPOINT: f.values.NEUTRAL_ENDPOINT, NEUTRAL_PREFIX: f.values.NEUTRAL_PREFIX };
  const proof = resolveApplicationLocalPrivateConfiguration(f.selected, explicit);
  if (!proof) throw new Error('Missing genuine declared-default proof');
  expect(proof.slots.map(slot => [slot.alias, slot.value])).toEqual([
    ['endpoint', explicit.NEUTRAL_ENDPOINT], ['prefix', explicit.NEUTRAL_PREFIX], ['retries', '0'], ['secure', 'false'],
  ]);
  expect(validateApplicationLocalPrivateConfiguration(proof, f.selected.id, f.runtime)).toEqual(proof);
  expect(resolveApplicationLocalPrivateConfiguration(f.selected, { ...explicit, NEUTRAL_RETRIES: '', NEUTRAL_SECURE: undefined })).toEqual(proof);
  const overridden = resolveApplicationLocalPrivateConfiguration(f.selected, { ...explicit, NEUTRAL_RETRIES: '3', NEUTRAL_SECURE: 'true' });
  expect(overridden?.slots.find(slot => slot.alias === 'secure')?.value).toBe('true');
  expect(overridden?.slots.find(slot => slot.alias === 'retries')?.value).toBe('3');
  const rotated = fixture(true, 2);
  expect(() => validateApplicationLocalPrivateConfiguration(proof, f.selected.id, rotated.runtime)).toThrow('RUNTIME_MISMATCH');
  let reads = 0;
  const accessor = Object.defineProperty({ ...explicit }, 'NEUTRAL_SECURE', { get() { reads++; return 'must-not-read'; } });
  expect(() => resolveApplicationLocalPrivateConfiguration(f.selected, accessor)).toThrow('SOURCE_UNRESOLVED');
  expect(reads).toBe(0);
  const inherited = Object.create({ NEUTRAL_SECURE: 'true', NEUTRAL_RETRIES: '99' });
  Object.defineProperty(inherited, 'NEUTRAL_ENDPOINT', { value: explicit.NEUTRAL_ENDPOINT });
  Object.defineProperty(inherited, 'NEUTRAL_PREFIX', { value: explicit.NEUTRAL_PREFIX });
  expect(resolveApplicationLocalPrivateConfiguration(f.selected, inherited)).toEqual(proof);
  for (const malformed of [{ NEUTRAL_RETRIES: '1.5' }, { NEUTRAL_SECURE: 'not-a-boolean' }]) {
    expect(() => resolveApplicationLocalPrivateConfiguration(f.selected, { ...explicit, ...malformed })).toThrow('SOURCE_UNRESOLVED');
  }
  expect(() => resolveApplicationLocalPrivateConfiguration(f.selected, {})).toThrow('SOURCE_UNRESOLVED');
});

it.each(['NEUTRAL_TOKEN', 'neutral_client_secret', 'NEUTRAL_PASSWORD', 'NEUTRAL_APIKEY', 'NEUTRAL_TOKEN_URL', 'NEUTRAL_ACCESS_KEY_ID'])
('refuses a secret-named source %s as configuration before reading a supplied value', reference => {
  const f = fixture(), first = f.runtime.configuration?.[0];
  if (!first) throw new Error('Missing required slot');
  const runtime = { ...f.runtime, configuration: [{ ...first, reference }] };
  let reads = 0;
  const values = Object.defineProperty({}, reference, { get() { reads++; return 'must-not-read'; } });
  expect(() => resolveApplicationLocalPrivateConfiguration({ ...f.selected, privateRuntime: runtime }, values))
    .toThrow(`CONFIGURATION_SECRET_SETTING: ${f.runtime.implementation} ${reference}: its name says it holds a secret`);
  expect(reads).toBe(0);
});

it('refuses a supplied secret value or credential-bearing URL by name, never echoing the value', () => {
  const f = fixture(), first = f.runtime.configuration?.[0];
  if (!first) throw new Error('Missing required slot');
  const resolve = (valueType: 'string' | 'url', value: string) => resolveApplicationLocalPrivateConfiguration(
    { ...f.selected, privateRuntime: { ...f.runtime, configuration: [{ ...first, valueType }] } }, { [first.reference]: value });
  for (const [valueType, value, reason] of [
    ['string', 'xoxb-neutralneutralneutralneutral', 'its value looks like a secret'],
    ['url', 'https://neutral:neutral-pass@neutral.example/', 'its URL carries credentials'],
    ['url', 'https://neutral.example/callback?key=neutral-value', 'its URL carries a query or fragment'],
    ['url', 'https://neutral.example/callback#neutral-value', 'its URL carries a query or fragment'],
  ] as const) {
    expect(() => resolve(valueType, value)).toThrow(`CONFIGURATION_SECRET_SETTING: ${f.selected.id} ${first.reference}: ${reason}`);
    try { resolve(valueType, value); } catch (error) { expect(String(error)).not.toContain(value); }
  }
  expect(resolve('url', 'https://neutral.example/callback')?.slots[0]?.value).toBe('https://neutral.example/callback');
});
