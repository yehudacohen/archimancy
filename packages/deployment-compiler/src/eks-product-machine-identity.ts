import { sha256Hex } from '@archimancy/deployment-contract';
import type { ApplicationEksProductSpec } from './eks-product-plan.js';

interface ApplicationEksProductMachineClientKey {
  readonly client: string;
  readonly revision: number;
}

export interface ApplicationEksProductMachineIdentity {
  readonly grants?: readonly (ApplicationEksProductMachineClientKey & {
    readonly consumer: string;
    readonly role: string;
    readonly scopes: readonly string[];
  })[];
  readonly clients?: readonly (ApplicationEksProductMachineClientKey & { readonly producer: string })[];
}

interface ApplicationEksProductMachineLink extends ApplicationEksProductMachineClientKey {
  readonly producer: string;
  readonly consumer: string;
}

export interface ApplicationEksProductMachineHistory extends ApplicationEksProductMachineLink {
  readonly status: 'active' | 'retired';
}

function linkKey({ producer, consumer, client, revision }: ApplicationEksProductMachineLink): string {
  return `${producer}/${consumer}/${client}/${revision}`;
}

export function applicationEksProductMachineCredential(link: ApplicationEksProductMachineLink, environment: string) {
  const clientId = `machine-${sha256Hex(`${environment}/${linkKey(link)}`).slice(0, 32)}`;
  return { clientId, remoteKey: `/${link.consumer}/${environment}/identity/${clientId}` };
}

function validLink({ producer, consumer, client, revision }: ApplicationEksProductMachineLink): boolean {
  return [producer, consumer, client].every(value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,30}$/u.test(value) && !value.endsWith('-'))
    && Number.isSafeInteger(revision) && revision > 0;
}

function addLink<T extends ApplicationEksProductMachineLink>(links: Map<string, T>, link: T): void {
  const key = linkKey(link);
  if (!validLink(link)) {
    throw new Error(`PRODUCT_MACHINE_CLIENT_INVALID: ${key} must name products, a client and a positive revision.`);
  }
  if (links.has(key)) throw new Error(`PRODUCT_MACHINE_CLIENT_DUPLICATE: ${key} is declared twice.`);
  links.set(key, link);
}

export function readApplicationEksProductMachineHistory(serialized: string): readonly ApplicationEksProductMachineHistory[] {
  let parsed: unknown;
  try { parsed = JSON.parse(serialized); } catch { parsed = undefined; }
  if (!Array.isArray(parsed) || !parsed.every(row => row && typeof row === 'object' && validLink(row)
    && (row.status === 'active' || row.status === 'retired')) || new Set(parsed.map(linkKey)).size !== parsed.length) {
    throw new Error('PRODUCT_MACHINE_HISTORY_INVALID: expected the saved machine client revisions.');
  }
  return parsed;
}

/** Both independently owned product definitions must select this exact link in the same environment. */
export function applicationEksProductMachineClients(
  spec: ApplicationEksProductSpec,
  peers: readonly ApplicationEksProductSpec[],
  parentDomain: string,
  previous: readonly ApplicationEksProductMachineHistory[],
) {
  const grants = new Map<string, ApplicationEksProductMachineLink & {
    readonly role: string;
    readonly scopes: readonly string[];
    readonly producerSecretStore: 'secrets-manager' | 'ssm-parameter-store';
  }>();
  const clients = new Map<string, ApplicationEksProductMachineLink>();
  const products = new Set<string>();
  for (const product of [spec, ...peers]) {
    if (product.environment !== spec.environment || products.has(product.product)) {
      throw new Error(`PRODUCT_MACHINE_PEER_INVALID: ${product.product} is duplicated or selects a different environment.`);
    }
    products.add(product.product);
    for (const { client, consumer, revision, role, scopes } of product.machineIdentity?.grants ?? []) {
      if (product.product !== spec.product && consumer !== spec.product) continue;
      if (!product.identity || !/^[a-z][a-z0-9-]{0,62}$/u.test(role)
        || !Array.isArray(scopes) || scopes.length === 0 || new Set(scopes).size !== scopes.length
        || !scopes.every(scope => typeof scope === 'string' && /^[A-Za-z0-9:_./-]+$/u.test(scope))) {
        throw new Error(`PRODUCT_MACHINE_GRANT_INVALID: ${product.product}/${client} requires Ory, a role and explicit OAuth scopes.`);
      }
      addLink(grants, {
        producer: product.product,
        consumer,
        client,
        revision,
        role,
        scopes: [...scopes].sort(),
        producerSecretStore: product.workloadSecretStore ?? 'secrets-manager',
      });
    }
    for (const { client, producer, revision } of product.machineIdentity?.clients ?? []) {
      if (product.product !== spec.product && producer !== spec.product) continue;
      addLink(clients, { producer, consumer: product.product, client, revision });
    }
  }

  const prior = new Map(previous.map(row => [linkKey(row), row]));
  const history: ApplicationEksProductMachineHistory[] = [];
  const links = [...new Set([...grants.keys(), ...clients.keys(), ...prior.keys()])].sort().flatMap(key => {
    const grant = grants.get(key);
    const held = prior.get(key);
    if (!grant || !clients.has(key)) {
      if (!held) throw new Error(`PRODUCT_MACHINE_CLIENT_UNPAIRED: ${key} requires both a producer grant and a consumer client.`);
      const peer = spec.product === held.producer ? held.consumer : held.producer;
      if (held.status === 'active' && !products.has(peer)) {
        throw new Error(`PRODUCT_MACHINE_PEER_REQUIRED: supply the current ${peer} definition to reconcile ${key}.`);
      }
      history.push({ ...held, status: 'retired' });
      return [];
    }
    const { producer, consumer, client, revision } = grant;
    if (held?.status === 'retired' || (!held && previous.some(row => row.producer === producer && row.consumer === consumer
      && row.client === client && row.revision >= revision))) {
      throw new Error(`PRODUCT_MACHINE_REVISION_RETIRED: ${key} requires a fresh higher revision.`);
    }
    history.push({ producer, consumer, client, revision, status: 'active' });
    return [{
      ...grant,
      ...applicationEksProductMachineCredential(grant, spec.environment),
      principalSubject: `${consumer}/${client}`,
      issuer: `https://${grant.producer}.${spec.environment}.${parentDomain}`,
    }];
  });
  return { links, history };
}
