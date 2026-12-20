import {
  type ApplicationMcpServerDefinition,
  applicationMcpCompatibility,
} from './contracts.js';

/**
 * Server Card and AI Catalog documents for pre-connection discovery, per the
 * MCP Server Card extension (SEP-2127,
 * https://github.com/modelcontextprotocol/ext-server-card). Cards carry only
 * identity, endpoint and protocol versions; tools stay behind tools/list.
 */
export const applicationMcpServerCardSchema =
  'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json' as const;
export const applicationMcpServerCardMediaType = 'application/mcp-server-card+json' as const;

export interface ApplicationMcpServerCard {
  readonly $schema: typeof applicationMcpServerCardSchema;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly title?: string;
  readonly remotes: readonly {
    readonly type: 'streamable-http';
    readonly url: string;
    readonly supportedProtocolVersions: readonly string[];
  }[];
  readonly _meta: {
    /**
     * Where an effectful tools/call carries its retry key: the same key
     * returns the original result instead of running the operation twice.
     */
    readonly 'archimancy/retry-key': {
      readonly requestMeta: 'archimancy/retry-key';
      readonly httpHeader: 'Idempotency-Key';
    };
  };
}

export interface ApplicationMcpAiCatalog {
  readonly specVersion: '1.0';
  readonly entries: readonly {
    readonly identifier: string;
    readonly type: typeof applicationMcpServerCardMediaType;
    readonly url: string;
  }[];
}

export function applicationMcpServerCard(input: {
  readonly application: string;
  readonly definition: Pick<
    ApplicationMcpServerDefinition,
    'name' | 'revision' | 'endpoint' | 'title' | 'description'
  >;
}): ApplicationMcpServerCard {
  const { definition } = input;
  const description = (
    definition.description
    ?? `${definition.title ?? definition.name} tools for ${input.application}.`
  ).slice(0, 100);
  return {
    $schema: applicationMcpServerCardSchema,
    name: applicationMcpServerCardName(definition.endpoint, definition.name),
    version: definition.revision.slice(0, 255),
    description,
    ...(definition.title ? { title: definition.title.slice(0, 100) } : {}),
    remotes: [{
      type: 'streamable-http',
      url: definition.endpoint,
      supportedProtocolVersions: [...applicationMcpCompatibility.supportedWireEras],
    }],
    _meta: {
      'archimancy/retry-key': { requestMeta: 'archimancy/retry-key', httpHeader: 'Idempotency-Key' },
    },
  };
}

/** Reverse-DNS card name: `example.com` + `catalog` becomes `com.example/catalog`. */
export function applicationMcpServerCardName(endpoint: string, server: string): string {
  const host = new URL(endpoint).hostname.replace(/^\[|\]$/gu, '');
  const namespace = /^[0-9.:]+$/u.test(host)
    ? 'localhost'
    : host.split('.').filter(Boolean).reverse().join('.');
  const name = server.replaceAll(/[^A-Za-z0-9._-]+/gu, '-');
  return `${namespace}/${name}`;
}

export function applicationMcpAiCatalog(
  cards: readonly ApplicationMcpServerCard[],
  options: { readonly cardUrl: (card: ApplicationMcpServerCard) => string },
): ApplicationMcpAiCatalog {
  return {
    specVersion: '1.0',
    entries: cards.map((card) => {
      const [namespace = 'localhost', name = 'mcp'] = card.name.split('/');
      const publisher = namespace.split('.').reverse().join('.');
      return {
        identifier: `urn:air:${publisher}:mcp:${name}`,
        type: applicationMcpServerCardMediaType,
        url: options.cardUrl(card),
      };
    }),
  };
}
