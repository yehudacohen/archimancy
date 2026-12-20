import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { app, applicationGraphFor, EventLog, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { ApplicationWorkflowObservationError, authorizeApplicationQueryWorkflowObservation } from '@archimancy/archimancy/workflow-runtime';
import { canonicalJsonV1String, createApplicationRequestAdmissionContextV1, validateApplicationAdmissionContextV1, withApplicationAdmissionExecutionV1 } from '@archimancy/core';
import { applicationAdmissionRejectionCodeV1 } from '@archimancy/core/admission';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { ApplicationAuthorityService, type ApplicationOperationAuthorizationRequest, InMemoryApplicationAuthorityRepository } from '@archimancy/operations';
import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { applicationOperationInputDigest } from '../../archimancy/src/application-operation-runtime.js';
import { createApplicationLocalQueryWorkflowObservationTransport } from '../../archimancy/src/query-runtime.js';
import { createArchimancyLocalWorkflowCallerAuthentication } from '../../server/src/local-resource.js';
import { applicationStaticAuthorityManifest, compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { requireApplicationWorkflowGatewayRuntimeBinding } from '../src/application-workflow-gateway-provider.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

it('executes the emitted Local receiver over HTTP with real caller tokens, signed envelopes and current query/workflow authority', async () => {
  const application = app('neutral-query-observation', {namespace:'neutral-query-observation'});
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({namespace:'neutral-query-observation'}));
  application.profile('local', profile => { profile.provide(WorkflowGateway, WorkflowGateway.local()); profile.provide(EventLog, EventLog.jetStream({name:'neutral-observation-events',namespace:'neutral-query-observation',provision:true})); });
  const records = pgTable('neutral_observation_records', {id:text('id').primaryKey()});
  const database = application.database.postgres('main', {schema:{records}});
  const Record = application.model(records, {name:'Record',database});
  const Root = application.workflow('neutral.root.v1', {input:type({id:'string'}),output:type({id:'string'})}, async input => input);
  const Read = Record.view({database,input:type({run:'string'}),output:type({phase:'string'}),authorize:()=>true}, async function workflowStatus() { return {phase:'Running'}; });
  application.role('starter').can(Root); application.role('reader').can(Read);
  const authored = applicationGraphFor(application.composition); if (!authored) throw new Error('Missing graph');
  const graph = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('local'));
  const catalog = {...compileApplicationOperationCatalog(graph),state:'active' as const};
  const query = catalog.operations.find(operation => operation.kind === 'query');
  const worker = graph.nodes.find(node => node.kind === 'workflowWorker');
  const manifest = applicationStaticAuthorityManifest(graph);
  if (!query || worker?.kind !== 'workflowWorker' || !manifest) throw new Error('Missing selected authority');
  const grant = {contract:Root.definition.id,application:graph.metadata.name,queryOperationId:query.id,queryVersion:query.version,
    catalogRevision:catalog.revision,audience:'gateway.neutral',target:query.authority.defaultScope};
  const writer = 'system:serviceaccount:neutral-query-observation:writer';
  const reader = 'system:serviceaccount:neutral-query-observation:reader';
  const credentials = [{caller:writer,token:'neutral-writer-token'},{caller:reader,token:'neutral-reader-token'}];
  const contract = workflowContract(graph,worker,catalog,[],[
    {nodeId:'server.writer',operator:'writer',namespace:'neutral-query-observation',serviceAccount:'writer',contracts:[Root.definition.id]},
    {nodeId:'gateway.neutral',operator:'reader',namespace:'neutral-query-observation',serviceAccount:'reader',contracts:[Root.definition.id],queryObservations:[grant]},
  ],manifest,'local',requireApplicationWorkflowGatewayRuntimeBinding(graph));
  const source = generatedWorkerSource(contract,'local',createApplicationRequiredNativeEnvironment());
  const first = source.indexOf('const gatewayContracts ='); const last = source.indexOf('const gatewayServer =',first);
  expect(first).toBeGreaterThan(-1); expect(last).toBeGreaterThan(first);
  const repository = new InMemoryApplicationAuthorityRepository(); const authority = new ApplicationAuthorityService(repository);
  await authority.reconcileStaticAuthorityManifest(manifest,catalog.revision, []);
  const calls: {operationId:string;inputDigest?:string}[] = [];
  const operationAuthority = {
    async authorize(request: ApplicationOperationAuthorizationRequest) {
      calls.push(request); const operation = catalog.operations.find(value=>value.id===request.operationId);
      if (!operation) throw new Error('Unknown operation');
      return authority.authorize({...request,application:catalog.application,catalog,operation});
    },
    revalidate: (receipt: Parameters<ApplicationAuthorityService['revalidateReceipt']>[0], boundary: 'execution', digest: string) => authority.revalidateReceipt(receipt,catalog,boundary,digest),
  };
  const principal = {...testApplicationPrincipal('alice',{catalogRevision:catalog.revision}),roles:['reader','starter'],audience:['gateway.neutral']};
  const base = createApplicationRequestAdmissionContextV1({admission:{principal,trustedContext:{}},operation:{id:query.id,transport:'http'},correlationId:'neutral-query'});
  const queryDigest = applicationOperationInputDigest({run:'signed-reference'});
  const allowed = await operationAuthority.authorize({principal,operationId:query.id,target:grant.target,audience:grant.audience,transport:'http',inputDigest:queryDigest,trustedContextDigest:base.trustedContext.digest});
  if (!allowed.allowed) throw new Error(allowed.code);
  const admission = withApplicationAdmissionExecutionV1(base,{authorizationReceipt:allowed.receipt});
  const admittedAt = new Date().toISOString(); let reads = 0; const rejections: unknown[] = [];
  // Execute the complete emitted receiver initializer/handlers, not an AST callback copy.
  // The workflow SDK/provider and coordination client are inert; authentication,
  // envelope validation, receiver routing and canonical authority service are real.
  const bindings = {
    Buffer,URL,Map,Set,Date,JSON,Promise,console:{error(value:unknown){rejections.push(value);}},ready:true,stopping:false,
    createHash,randomUUID,canonicalJsonV1String,applicationOperationInputDigest,operationAuthority,
    generatedJsonHash:createHash,generatedJsonInflate:gunzipSync,
    createSignedEnvelopeCodec,signedEnvelopeUtf8Key,staticSignedEnvelopeKeyProvider,validateApplicationAdmissionContextV1,
    observeApplicationRuntimeIntegrityEnvelope:()=>undefined,workflowAdmissionRejectionCode:applicationAdmissionRejectionCodeV1,authorizeApplicationQueryWorkflowObservation,ApplicationWorkflowObservationError,
    createArchimancyLocalWorkflowCallerAuthentication,createArchimancyLocalCoordinationClient:()=>({}),createHatchetWorkflowRuntimeFromClient:()=>({}),
    hatchet:{runs:{cancel(){throw new Error('Unexpected mutation');}}},
    observeHatchetWorkflowRun:async()=>{reads++;return {phase:'Running',admittedAt};},
    requiredEnv:(name:string)=> name==='ARCHIMANCY_WORKFLOW_NAMESPACE'?'neutral-query-observation':name==='ARCHIMANCY_LOCAL_WORKFLOW_CALLERS'?JSON.stringify(credentials):'neutral-private-key-with-more-than-32-bytes',
  };
  const failureStart = source.indexOf('function boundedGatewayFailureDetail(');
  const failureEnd = source.indexOf('\n}', failureStart);
  expect(failureStart).toBeGreaterThan(-1);
  expect(failureEnd).toBeGreaterThan(failureStart);
  const failureDetail = source.slice(failureStart, failureEnd + 2);
  const api = new Function(...Object.keys(bindings),failureDetail+'\n'+source.slice(first,last)+`; return {handleGatewayRequest,gatewayAdmission,gatewayRunReference,gatewayAdmissionOwnerDigest};`)(...Object.values(bindings));
  const server = createServer(api.handleGatewayRequest); await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address = server.address(); if (!address || typeof address==='string') throw new Error('Missing listener');
  const origin = `http://127.0.0.1:${address.port}`;
  const referencePayload = {protocol:'archimancy.workflow-run-reference/v1alpha1',contract:Root.definition.id,caller:writer,runId:'provider-run',admittedAt,
    ownerDigest:api.gatewayAdmissionOwnerDigest(admission),inputDigest:applicationOperationInputDigest({id:'original-workflow-input'})};
  const signedReference = await api.gatewayRunReference.sign(referencePayload);
  const anonymousAdmission = await api.gatewayAdmission.sign({...admission,principal:{...principal,kind:'anonymous'}},{expiresInMs:60000});
  const send = async (method:string, current=admission, reference=signedReference) => fetch(`${origin}/v1/workflows/${Root.definition.id}/runs/${encodeURIComponent(reference)}`,{
    method,headers:{authorization:'Bearer neutral-reader-token','x-archimancy-workflow-admission':await api.gatewayAdmission.sign(current,{expiresInMs:60000})},signal:AbortSignal.timeout(5000),
  });
  try {
    const transport = createApplicationLocalQueryWorkflowObservationTransport({endpoint:origin,contract:Root.definition.id,token:'neutral-reader-token',maximumResponseBytes:4096,sealAdmission:value=>api.gatewayAdmission.sign(value,{expiresInMs:60000})});
    expect(await transport(signedReference,{admission,signal:new AbortController().signal,timeoutMs:5000})).toMatchObject({phase:'Running',admittedAt}); expect(reads).toBe(1);
    expect(rejections).toEqual([]);
    expect(calls.some(call=>call.operationId===query.id&&call.inputDigest===queryDigest)).toBe(true);
    expect(calls.some(call=>call.operationId.includes('/workflows/')&&call.inputDigest===referencePayload.inputDigest)).toBe(true);
    for (const method of ['POST','DELETE']) expect((await send(method)).status).toBe(403);
    const dispatch = await fetch(`${origin}/v1/workflows/${Root.definition.id}/runs`,{method:'POST',headers:{authorization:'Bearer neutral-reader-token','idempotency-key':'neutral-forbidden-dispatch','content-type':'application/json'},body:JSON.stringify({input:{id:'one'}}),signal:AbortSignal.timeout(5000)});
    expect(dispatch.status).toBe(403); expect(reads).toBe(1);
    const anonymousResponse = await fetch(`${origin}/v1/workflows/${Root.definition.id}/runs/${encodeURIComponent(signedReference)}`,{headers:{authorization:'Bearer neutral-reader-token','x-archimancy-workflow-admission':anonymousAdmission},signal:AbortSignal.timeout(5000)});
    expect(anonymousResponse.status).toBe(403); expect(reads).toBe(1);
    const wrongQuery = {...admission,authorizationReceipt:{...allowed.receipt,operationVersion:'foreign-version'}};
    expect((await send('GET',wrongQuery)).status).toBe(403);
    const foreignOwner = await api.gatewayRunReference.sign({...referencePayload,ownerDigest:'sha256:'+'f'.repeat(64)});
    expect((await send('GET',admission,foreignOwner)).status).toBe(403);
    const foreignCaller = await api.gatewayRunReference.sign({...referencePayload,caller:'system:serviceaccount:neutral-query-observation:foreign'});
    expect((await send('GET',admission,foreignCaller)).status).toBe(403);
    const signatureOffset = signedReference.lastIndexOf('.') + 1;
    const malformed = signedReference.slice(0,signatureOffset)+(signedReference[signatureOffset]==='a'?'b':'a')+signedReference.slice(signatureOffset+1);
    expect((await send('GET',admission,malformed)).status).not.toBe(200);
    expect(reads).toBe(1);
    const role = (await repository.snapshot()).roles.find(role=>role.name==='starter'); if (!role) throw new Error('Missing role');
    await repository.putRole({...role,retiredAt:new Date().toISOString()});
    expect((await send('GET')).status).toBe(403); expect(reads).toBe(1);
    await repository.putRole(role);
    const readerRole = (await repository.snapshot()).roles.find(value=>value.name==='reader'); if (!readerRole) throw new Error('Missing reader role');
    await repository.putRole({...readerRole,retiredAt:new Date().toISOString()});
    expect((await send('GET')).status).toBe(403); expect(reads).toBe(1);
  } finally { server.closeAllConnections(); await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve())); }
}, 15000);
