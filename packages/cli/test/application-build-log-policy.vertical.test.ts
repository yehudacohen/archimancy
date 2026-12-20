import { expect, it } from 'vitest';
import { applicationBuildTypeKroLogLevel, cliProcessTypeKroLogLevel } from '../src/application-build-log-policy.js';

it('keeps TypeKro emission warnings out of Local development builds, and only there', () => {
  expect(applicationBuildTypeKroLogLevel({ localDevelopment: true }, {})).toBe('error');
  expect(applicationBuildTypeKroLogLevel({}, {})).toBeUndefined();
  expect(applicationBuildTypeKroLogLevel({ localDevelopment: false }, {})).toBeUndefined();
  // --verbose asks for every detail; an explicit level is the caller's choice.
  expect(applicationBuildTypeKroLogLevel({ localDevelopment: true, verbose: true }, {})).toBeUndefined();
  expect(applicationBuildTypeKroLogLevel({ localDevelopment: true }, { TYPEKRO_LOG_LEVEL: 'debug' })).toBe('debug');
});

it('applies the Local development TypeKro level to the dev process itself', () => {
  expect(cliProcessTypeKroLogLevel(['dev', '--profile', 'local'], {})).toBe('error');
  expect(cliProcessTypeKroLogLevel(['dev', '--admit-only'], {})).toBe('error');
  expect(cliProcessTypeKroLogLevel(['dev', '--profile', 'local', '--verbose'], {})).toBeUndefined();
  expect(cliProcessTypeKroLogLevel(['deploy', 'src/application.ts'], {})).toBeUndefined();
  expect(cliProcessTypeKroLogLevel(['dev'], { TYPEKRO_LOG_LEVEL: 'warn' })).toBe('warn');
});
