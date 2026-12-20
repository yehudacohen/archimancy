import { createServer } from 'node:http';
import type { ApplicationAuthorizationReceipt } from '@archimancy/core';
import { createApplicationRequestAdmissionContextV1, withApplicationAdmissionExecutionV1 } from '@archimancy/core';
import { expect, it, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { createApplicationLocalQueryWorkflowObservationTransport } from '../src/application-query-workflow-observer.js';
function fixture() {
  const operationId = 'archimancy://queries/neutral/snapshot';
  const base = createApplicationRequestAdmissionContextV1({admission:{principal:testApplicationPrincipal('reader'),trustedContext:{}},operation:{id:operationId,transport:'http'},correlationId:'neutral-query'});
  const receipt:ApplicationAuthorizationReceipt = {apiVersion:'archimancy.authorizationReceipt/v1alpha1',id:'receipt-neutral',application:'test',operationId,operationVersion:'v1',catalogRevision:'catalog-test-v1',authorityRevision:base.authorityRevision,principal:base.principal,trustedContextDigest:base.trustedContext.digest,matchedPermissionIds:[],matchedGrantIds:[],inputDigest:'sha256:'+'a'.repeat(64),target:{kind:'all'},scopeEvidence:[],audience:'gateway.neutral',transport:'http',admittedAt:new Date().toISOString()};
  return {admission:withApplicationAdmissionExecutionV1(base,{authorizationReceipt:receipt}),signal:new AbortController().signal,timeoutMs:500};
}
it('refuses declared DNS, external/credential-bearing origins and absent issuance before sealing', () => {
  for (const endpoint of ['invalid neutral private endpoint', 'http://worker.example.test:8080','https://127.0.0.1:8080','http://127.0.0.1:8080/path','http://user:pass@127.0.0.1:8080']) {
    expect(()=>createApplicationLocalQueryWorkflowObservationTransport({endpoint,contract:'neutral.root.v1',token:'neutral-issued-token',maximumResponseBytes:128,sealAdmission:async()=>''})).toThrow('TRANSPORT_INVALID');
  }
  expect(()=>createApplicationLocalQueryWorkflowObservationTransport({endpoint:'http://127.0.0.1:8080',contract:'neutral.root.v1',token:'',maximumResponseBytes:128,sealAdmission:async()=>''})).toThrow('TRANSPORT_INVALID');
});
it('refuses missing receipts and anonymous admissions before signing or network access', async () => {
  const sealAdmission = vi.fn(async()=> 'neutral-signed-admission');
  const read = createApplicationLocalQueryWorkflowObservationTransport({endpoint:'http://127.0.0.1:8080',contract:'neutral.root.v1',token:'neutral-issued-token',maximumResponseBytes:128,sealAdmission});
  const f = fixture();
  const {authorizationReceipt:_receipt,...withoutReceipt}=f.admission;
  await expect(read('reference',{...f,admission:withoutReceipt})).rejects.toThrow('ADMISSION_INVALID');
  // Deliberately malformed runtime input; no typed anonymous principal is minted.
  await expect(Reflect.apply(read,undefined,['reference',{...f,admission:{...f.admission,principal:{...f.admission.principal,kind:'anonymous'}}}])).rejects.toThrow('ADMISSION_INVALID');
  expect(sealAdmission).not.toHaveBeenCalled();
});
it('bounds streamed bytes, refuses redirects without forwarding credentials, and names denied/unavailable reads', async () => {
  let redirected = 0; let mode = 'large';
  const server = createServer((request,response)=>{
    if (request.url?.startsWith('/redirected')) {redirected++;response.end('{}');return;}
    if (mode==='redirect') {response.writeHead(302,{location:'/redirected'});response.end();return;}
    if (mode==='denied') {response.writeHead(403);response.end('{}');return;}
    response.writeHead(200,{'content-type':'application/json'});response.end(JSON.stringify({phase:'Running',admittedAt:new Date().toISOString(),padding:'x'.repeat(1000)}));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address = server.address(); if (!address || typeof address==='string') throw new Error('Missing listener');
  const read = createApplicationLocalQueryWorkflowObservationTransport({endpoint:`http://127.0.0.1:${address.port}`,contract:'neutral.root.v1',token:'neutral-issued-token',maximumResponseBytes:128,sealAdmission:async()=> 'neutral-signed-admission'});
  try {
    await expect(read('reference',fixture())).rejects.toThrow('RESPONSE_BUDGET');
    mode='redirect';await expect(read('reference',fixture())).rejects.toThrow('TRANSPORT_UNAVAILABLE');expect(redirected).toBe(0);
    mode='denied';await expect(read('reference',fixture())).rejects.toThrow('AUTHORIZATION_DENIED');
  } finally {server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

it('keeps signer and interrupted-body errors value-free', async () => {
  const signer=createApplicationLocalQueryWorkflowObservationTransport({endpoint:'http://127.0.0.1:8080',contract:'neutral.root.v1',token:'neutral-issued-token',maximumResponseBytes:1024,sealAdmission:async()=>{throw new Error('neutral-private-signing-material');}});
  await expect(signer('reference',fixture())).rejects.toThrow(/^APPLICATION_QUERY_WORKFLOW_OBSERVATION_ADMISSION_INVALID$/);
  const server=createServer((_request,response)=>{
    response.writeHead(200,{'content-type':'application/json'});response.write('{"private":"neutral-private-body');response.flushHeaders();
    setImmediate(()=>response.destroy());
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();if(!address||typeof address==='string')throw new Error('Missing listener');
  const read=createApplicationLocalQueryWorkflowObservationTransport({endpoint:`http://127.0.0.1:${address.port}`,contract:'neutral.root.v1',token:'neutral-issued-token',maximumResponseBytes:1024,sealAdmission:async()=> 'neutral-signed-admission'});
  try {await expect(read('reference',fixture())).rejects.toThrow(/^APPLICATION_QUERY_WORKFLOW_OBSERVATION_TRANSPORT_UNAVAILABLE$/);}
  finally {server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
