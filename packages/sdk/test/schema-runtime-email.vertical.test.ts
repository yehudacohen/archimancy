import {type as arkType} from 'arktype';
import {describe,expect,it} from 'vitest';
import {emitArkTypeStructuralJsonSchema,normalizeSchema} from '../src/schema-runtime.js';
describe('emitted email format compatibility',()=>{
 it('accepts exactly what an authored string.email accepts, over the JSON wire',()=>{
  const authored=arkType({customerEmail:'string.email'});
  const emitted=emitArkTypeStructuralJsonSchema(authored);
  // The normal compiler wire is JSON; it cannot retain the live predicate.
  const receiver=normalizeSchema({kind:'jsonSchema',ref:{kind:'jsonSchema',exportName:'NeutralEmail'},schema:JSON.parse(JSON.stringify(emitted))},'NeutralEmail');
  const values=['sam@example.com','first.last+tag@sub.example.org','sam@localhost','sam@example','@example.com','sam example@example.com','sam@example.c','',' sam@example.com'];
  for(const customerEmail of values)expect(receiver.validate({customerEmail}).ok).toBe(authored.allows({customerEmail}));
 });
});
