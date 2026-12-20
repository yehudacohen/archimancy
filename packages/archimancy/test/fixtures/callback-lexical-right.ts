import { type } from 'arktype';
import { bindApplicationCallableDependencies } from '../../src/application-provider-dependencies.js';

const schema = type("string >= 2");

export const check = bindApplicationCallableDependencies(
  function check(value: unknown) { return schema.allows(value); },
  [{ identifier: 'schema.allows', value: schema.allows, awaited: false }],
);
