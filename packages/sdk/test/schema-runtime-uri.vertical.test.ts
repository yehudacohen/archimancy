import type {JsonObject} from '@archimancy/core';
import {type as arkType} from 'arktype';
import {describe,expect,it} from 'vitest';
import {emitArkTypeStructuralJsonSchema,normalizeSchema,toRuntimeSchema} from '../src/schema-runtime.js';
const runtime=(schema:JsonObject)=>toRuntimeSchema({kind:'jsonSchema',ref:{kind:'jsonSchema',exportName:'NeutralUri'},schema});
describe('emitted URI format compatibility',()=>{
 it('round-trips every branch of an authored URL union without accepting an invalid URL',()=>{
  const authored=arkType({state:"'available'",location:'string.url'}).or({state:"'unavailable'"});
  const emitted=emitArkTypeStructuralJsonSchema(authored);
  // The normal compiler wire is JSON; it cannot retain the live predicate.
  const receiver=normalizeSchema({kind:'jsonSchema',ref:{kind:'jsonSchema',exportName:'NeutralUriUnion'},schema:JSON.parse(JSON.stringify(emitted))},'NeutralUriUnion');
  for(const value of [{state:'unavailable'},{state:'available',location:'https://example.test/evidence'},{state:'available',location:'not a URL'},{state:'unknown'}])expect(receiver.validate(value).ok).toBe(authored.allows(value));
 });
 it('uses the same WHATWG URL parser as the maintained authoring predicate, without a relative base',()=>{
  const authored=arkType('string.url'),receiver=runtime({type:'object',properties:{location:{type:'string',format:'uri'}},required:['location']});
  const values=['https://example.test/a?b=1#c','http://localhost:8080','mailto:reader@example.test','urn:neutral:asset','data:text/plain,neutral','file:///neutral/not-opened',' https://example.test/ ','','../relative','/absolute/path','not a URL','http://','https://[broken'];
  for(const location of values)expect(receiver.validate({location}).ok).toBe(authored.allows(location));
 });
 it('validates nested referenced and nullable URI strings in arrays',()=>{
  const receiver=runtime({type:'object',properties:{links:{type:'array',items:{$ref:'#/$defs/link'}}},required:['links'],$defs:{link:{anyOf:[{type:'null'},{type:'string',format:'uri'}]}}});
  expect(receiver.validate({links:[null,'https://example.test/','urn:neutral:one']}).ok).toBe(true);
  expect(receiver.validate({links:['https://example.test/','relative']}).ok).toBe(false);
  expect(receiver.validate({links:[3]}).ok).toBe(false);
 });
 it('keeps URI validation observational and returns the original accepted data',()=>{
  const receiver=runtime({type:'object',properties:{location:{type:'string',format:'uri'}},required:['location']}),value={location:' https://example.test/ '};
  const result=receiver.validate(value);expect(result.ok).toBe(true);if(result.ok)expect(result.value).toBe(value);expect(value.location).toBe(' https://example.test/ ');
  const emitted=receiver.emitJsonSchema();expect(emitted.ok).toBe(true);if(emitted.ok){expect(emitted.value.diagnostics).toEqual([]);expect(emitted.value.schema).toEqual({type:'object',properties:{location:{type:'string',format:'uri'}},required:['location']});}
 });
 it('retains sibling enum constraints and closed refusal of unimplemented formats',()=>{
  expect(runtime({type:'object',properties:{location:{type:'string',format:'uri',enum:['not a URL']}},required:['location']}).validate({location:'not a URL'}).ok).toBe(false);
  for(const format of ['uri-reference','url','neutral-custom']){const result=runtime({type:'object',properties:{location:{type:'string',format}},required:['location']}).validate({location:'https://example.test/'});expect(result.ok).toBe(false);if(!result.ok)expect(result.error.code).toBe('SCHEMA_UNSUPPORTED');}
 });
});
