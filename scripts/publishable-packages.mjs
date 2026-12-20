import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

/**
 * Private maintained workspace components that are built and packed for
 * internal workspace/cohort consumption, but MUST NEVER be published to public
 * npm or exported to any public repository or public contract inventory.
 */
export const privateWorkspacePackageNames = Object.freeze([
  'ecommerce-platform',
  'ecommerce-stripe-connect',
]);

export const privateWorkspacePackageDirectories = Object.freeze(
  privateWorkspacePackageNames.map((name) => `packages/${name}`),
);

export const privateWorkspacePackageManifestPaths = Object.freeze(
  privateWorkspacePackageDirectories.map((directory) => `${directory}/package.json`),
);

const privateWorkspacePackageNameSet = new Set(privateWorkspacePackageNames);
const privateWorkspacePackageDirectorySet = new Set(privateWorkspacePackageDirectories);

export const publishablePackageNames = Object.freeze([
  'archimancy',
  'cli',
  'client',
  'react',
  'server',
  'hono',
  'vite',
  'tanstack-start',
  'ai',
  'ml',
  'ai-tanstack',
  'approvals',
  'artifacts',
  'documents',
  'agents',
  'agent-control',
  'knowledge',
  'integrations',
  'billing',
  'billing-stripe',
  'webhook-schemes',
  'notifications',
  'notifications-smtp',
  'web-search',
  'web-search-searxng',
  'web-retrieval-http',
  'research',
  'conversations',
  'data-lifecycle',
  'definitions',
  'workspaces',
  'code-agent',
  'browser',
  'browser-process',
  'dev',
  'start-agentic',
  'create-archimancy',
  'evals',
  'usage',
  'identity',
  'identity-ory',
  'identity-postgres',
  'mcp',
  'core',
  'operations',
  'operations-ui',
  'deployment-contract',
  'deployment-compiler',
  'deployment-typekro',
  'deployment-provider-harbor',
  'deployment-provider-kubernetes',
  'deployment-provider-oci',
  'deployment-alchemy',
  'sdk',
  'compiler',
  'runtime-contract',
  'runtime',
  'runtimes',
  'studio',
  'biomancy',
  'runtime-s3',
  'runtime-hatchet',
  'runtime-nats',
  'runtime-kubernetes',
  'runtime-postgres',
  'runtime-aws',
  'runtime-celld',
  'runtime-agent-substrate',
  'runtime-rivet',
  'runtime-satellite',
  'celld-operator',
  'runtime-otel',
  'runtime-duckdb',
  'search',
  'runtime-opensearch',
  'runtime-ai',
  'testing',
  'typekro-adapter',
  'typetainer',
]);

export const publishablePackageDirectories = Object.freeze(
  publishablePackageNames.map((name) => `packages/${name}`),
);

export const publishablePackageManifestPaths = Object.freeze(
  publishablePackageDirectories.map((directory) => `${directory}/package.json`),
);

const publishOrder = [
  'core',
  'ai',
  'ai-tanstack',
  'identity',
  'identity-ory',
  'identity-postgres',
  'operations',
  'mcp',
  'deployment-contract',
  'deployment-compiler',
  'deployment-typekro',
  'deployment-provider-harbor',
  'deployment-provider-kubernetes',
  'deployment-provider-oci',
  'deployment-alchemy',
  'runtime-contract',
  'typetainer',
  'sdk',
  'testing',
  'runtime',
  'biomancy',
  'runtime-aws',
  'runtime-celld',
  'celld-operator',
  'runtime-otel',
  'typekro-adapter',
  'client',
  'react',
  'server',
  'hono',
  'vite',
  'tanstack-start',
  'archimancy',
  'code-agent',
  'browser',
  'browser-process',
  'runtime-agent-substrate',
  'runtime-rivet',
  'ml',
  'approvals',
  'artifacts',
  'documents',
  'agents',
  'knowledge',
  'integrations',
  'billing',
  'webhook-schemes',
  'billing-stripe',
  'notifications',
  'notifications-smtp',
  'web-search',
  'web-search-searxng',
  'web-retrieval-http',
  'research',
  'conversations',
  'data-lifecycle',
  'definitions',
  'workspaces',
  'dev',
  'evals',
  'usage',
  'agent-control',
  'operations-ui',
  'start-agentic',
  'create-archimancy',
  'runtime-s3',
  'runtime-hatchet',
  'runtime-nats',
  'runtime-kubernetes',
  'runtime-postgres',
  'runtime-satellite',
  'runtime-duckdb',
  'search',
  'runtime-opensearch',
  'runtime-ai',
  'runtimes',
  'studio',
  'compiler',
  'cli',
];

/** Pure permutation check, not a package/source/consumer admission grant. */
export function assertPublishablePackageOrder(names, order) {
  if (!Array.isArray(names) || !Array.isArray(order) || names.length === 0
    || [...names].some((name) => typeof name !== 'string' || name.length === 0)
    || new Set(names).size !== names.length || order.length !== names.length
    || new Set(order).size !== names.length || [...order].some((name) => !names.includes(name))) {
    throw new Error('The Archimancy publish order must contain every publishable package exactly once.');
  }
}

/** Bun's archive-name formatting for already validated manifest name/version.
 * Formatting does not validate manifests, paths, bytes, provenance or eligibility. */
export function publishablePackageArchiveFilename(packageName, version) {
  const stem = packageName.startsWith('@')
    ? `${packageName.slice(1, packageName.indexOf('/'))}-${packageName.slice(packageName.indexOf('/') + 1)}`
    : packageName;
  return `${stem}-${version}.tgz`;
}

assertPublishablePackageOrder(publishablePackageNames, publishOrder);

export const publishOrderDirectories = Object.freeze(publishOrder.map((name) => `packages/${name}`));

export const publicPackageNames = Object.freeze(
  publishablePackageNames.filter((name) => !privateWorkspacePackageNameSet.has(name)),
);

export const publicPackageDirectories = Object.freeze(
  publicPackageNames.map((name) => `packages/${name}`),
);

export const publicPackageManifestPaths = Object.freeze(
  publicPackageDirectories.map((directory) => `${directory}/package.json`),
);

export const publicPublishOrderDirectories = Object.freeze(
  publishOrderDirectories.filter((directory) => !privateWorkspacePackageDirectorySet.has(directory)),
);

function normalizePackageDirectory(directory) {
  return String(directory).replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
}

/**
 * Fail-closed guard for public npm publication, public dry-run packing, and
 * public contract generation. Rejects any private maintained component or any
 * package whose manifest sets `private: true`, lacks `Apache-2.0` licensing,
 * lacks `publishConfig.access === 'public'`, or depends on a private package.
 */
export async function assertPublicPublicationExcludesPrivatePackages(
  packageDirectories,
  options = {},
) {
  const root = resolve(options.root ?? process.cwd());
  const readManifest = options.readManifest ?? (async (directory) =>
    JSON.parse(await readFile(resolve(root, directory, 'package.json'), 'utf8')));
  const knownPrivateNames = new Set(options.privatePackageNames ?? []);
  const privateDirectories = new Set(
    (options.privatePackageDirectories ?? privateWorkspacePackageDirectories).map(normalizePackageDirectory),
  );
  if (knownPrivateNames.size === 0) {
    for (const privateDir of privateDirectories) {
      try {
        const manifest = await readManifest(privateDir);
        if (typeof manifest?.name === 'string' && manifest.name.length > 0) {
          knownPrivateNames.add(manifest.name);
        }
      } catch {
        // Optional when validating synthetic directory subsets outside the monorepo.
      }
    }
  }
  const failures = [];
  const loaded = [];
  for (const rawDirectory of packageDirectories) {
    const directory = normalizePackageDirectory(rawDirectory);
    if (privateDirectories.has(directory)) {
      failures.push(`PUBLIC_PUBLICATION_PRIVATE_PACKAGE_FORBIDDEN: ${directory} is a private maintained component and must never be published publicly.`);
      continue;
    }
    const manifest = await readManifest(directory);
    loaded.push({ directory, manifest });
    if (manifest?.private === true) {
      if (typeof manifest.name === 'string' && manifest.name.length > 0) knownPrivateNames.add(manifest.name);
      failures.push(`PUBLIC_PUBLICATION_PRIVATE_PACKAGE_FORBIDDEN: ${directory} (${manifest.name ?? 'unnamed'}) declares "private": true and cannot be published publicly.`);
      continue;
    }
    if (manifest?.license !== 'Apache-2.0') {
      failures.push(`PUBLIC_PUBLICATION_PRIVATE_PACKAGE_FORBIDDEN: ${directory} (${manifest?.name ?? 'unnamed'}) must declare license "Apache-2.0" for public publication, got ${JSON.stringify(manifest?.license)}.`);
    }
    if (manifest?.publishConfig?.access !== 'public') {
      failures.push(`PUBLIC_PUBLICATION_PRIVATE_PACKAGE_FORBIDDEN: ${directory} (${manifest?.name ?? 'unnamed'}) must declare publishConfig.access === "public" for public publication.`);
    }
  }
  for (const { directory, manifest } of loaded) {
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const dependency of Object.keys(manifest?.[field] ?? {})) {
        if (knownPrivateNames.has(dependency)) {
          failures.push(`PUBLIC_PUBLICATION_PRIVATE_PACKAGE_DEPENDENCY: public package ${directory} (${manifest?.name ?? 'unnamed'}) references private package ${dependency} in ${field}.`);
        }
      }
    }
  }
  if (failures.length > 0) {
    throw new Error(failures.join('\n'));
  }
}

/**
 * Fail-closed guard for public repository exports / mirrors. Rejects any path
 * matching or nested inside a private workspace package directory.
 */
export function assertPublicRepoExportExcludesPrivatePaths(
  exportedPaths,
  privateDirectories = privateWorkspacePackageDirectories,
) {
  const forbidden = privateDirectories.map(normalizePackageDirectory);
  const failures = [];
  for (const rawPath of exportedPaths) {
    const normalized = normalizePackageDirectory(rawPath);
    for (const prefix of forbidden) {
      if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
        failures.push(`PUBLIC_REPO_EXPORT_PRIVATE_PATH_FORBIDDEN: ${normalized} belongs to private maintained component ${prefix} and must be excluded from public repository export.`);
      }
    }
  }
  if (failures.length > 0) {
    throw new Error(failures.join('\n'));
  }
}
