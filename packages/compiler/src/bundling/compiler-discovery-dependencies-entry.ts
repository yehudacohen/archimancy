/** Static checkpoint entry ONLY: the maintained authoring SDK's TypeKro
 * and supported runtime-AI definition dependency surfaces. Discovery already resolves these compiler-owned imports
 * outside its bundle. The checkpoint must trace their actual code/assets before
 * any nominal supplier-module exemption is possible. NEVER import/evaluate this
 * entry from a runtime: write:false esbuild input selection is its only caller.
 * Unknown/opaque/native members and every existing seal/currentness/size limit
 * still refuse. The source contract test follows the maintained SDK, not a
 * qualification application's import list. */
export * as typeKro from 'typekro';
export * as apisix from 'typekro/apisix';
export * as certManager from 'typekro/cert-manager';
export * as cilium from 'typekro/cilium';
export * as clickhouse from 'typekro/clickhouse';
export * as cnpg from 'typekro/cnpg';
export * as containers from 'typekro/containers';
export * as externalDns from 'typekro/external-dns';
export * as flux from 'typekro/flux';
export * as gatewayApi from 'typekro/gateway-api';
export * as harbor from 'typekro/harbor';
export * as helm from 'typekro/helm';
export * as inngest from 'typekro/inngest';
export * as kro from 'typekro/kro';
export * as kubernetes from 'typekro/kubernetes';
export * as nats from 'typekro/nats';
export * as ory from 'typekro/ory';
export * as pebble from 'typekro/pebble';
export * as rook from 'typekro/rook';
export * as searxng from 'typekro/searxng';
export * as simple from 'typekro/simple';
export * as valkey from 'typekro/valkey';
export * as webapp from 'typekro/webapp';

// Runtime definitions are a declared compiler dependency and may be loaded by
// application/provider discovery. A namespace export makes the ordinary static
// builder trace their actual public module/import graph; no vendor path or root
// exemption is supplied. This entry is NEVER evaluated by the checkpoint.
export * as runtimeAI from '@archimancy/runtime-ai';
