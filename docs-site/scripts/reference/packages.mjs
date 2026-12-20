// Renders reference/packages.mdx from docs/v0.9-public-contract.json.
//
// Brief: list every public package with its description, maturity and entry points, grouped by purpose
// (authoring, runtimes, providers, tooling), and link each to the page that documents it. Every package in
// the contract must have a row in `catalog` below, so a new package fails generation until someone decides
// its group and page.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { code, docsBase, frontmatter, generatedNote, maturity, readJson, root, table, text, undocumentedPackages } from './shared.mjs';

const groups = [
  {
    id: 'authoring',
    title: 'Authoring',
    intro: 'Packages your application code imports: the application graph, building blocks, maintained modules and web integrations.',
  },
  {
    id: 'runtimes',
    title: 'Runtimes',
    intro: 'Runtime bundles and the contracts a runtime host implements.',
  },
  {
    id: 'providers',
    title: 'Providers',
    intro: 'Concrete implementations a profile selects for a capability. Your code rarely imports these directly.',
  },
  {
    id: 'tooling',
    title: 'Tooling',
    intro: 'The command line, starters, compiler, deployment, testing and development tools.',
  },
];

// group, docs page slug (under the base path), or null when no page covers the package yet.
const catalog = {
  '@archimancy/archimancy': ['authoring', 'learn/concepts/application-graph'],
  '@archimancy/core': ['authoring', 'learn/concepts/application-graph'],
  '@archimancy/sdk': ['authoring', 'building-blocks/lifecycle/operators-and-custom-resources'],
  '@archimancy/operations': ['authoring', 'building-blocks/behavior/commands-and-operations'],
  '@archimancy/identity': ['authoring', 'building-blocks/identity/identity-sessions-oauth'],
  '@archimancy/mcp': ['authoring', 'building-blocks/interfaces/mcp-servers-and-tools'],
  '@archimancy/ai': ['authoring', 'building-blocks/ai/models-and-tools'],
  '@archimancy/ai-tanstack': ['authoring', 'building-blocks/ai/models-and-tools'],
  '@archimancy/agents': ['authoring', 'building-blocks/ai/agents-and-profiles'],
  '@archimancy/agent-control': ['authoring', 'building-blocks/ai/managed-agent-control'],
  '@archimancy/approvals': ['authoring', 'building-blocks/identity/approvals-and-review-queues'],
  '@archimancy/artifacts': ['authoring', 'building-blocks/data/object-storage-and-artifacts'],
  '@archimancy/billing': ['authoring', 'building-blocks/modules/billing-plans-entitlements'],
  '@archimancy/browser': ['authoring', 'building-blocks/ai/browser-actors'],
  '@archimancy/code-agent': ['authoring', 'building-blocks/ai/code-agents-and-workspaces'],
  '@archimancy/conversations': ['authoring', 'building-blocks/ai/conversations-and-memory'],
  '@archimancy/data-lifecycle': ['authoring', 'building-blocks/data/data-lifecycle'],
  '@archimancy/definitions': ['authoring', 'learn/concepts/metadata-driven-applications'],
  '@archimancy/documents': ['authoring', 'building-blocks/modules/documents-and-publication'],
  '@archimancy/evals': ['authoring', 'building-blocks/ai/evaluations'],
  '@archimancy/integrations': ['authoring', 'building-blocks/modules/integrations'],
  '@archimancy/knowledge': ['authoring', 'building-blocks/ai/knowledge-sources'],
  '@archimancy/ml': ['authoring', 'building-blocks/ai/typed-ml-models'],
  '@archimancy/notifications': ['authoring', 'building-blocks/interfaces/notifications-and-email'],
  '@archimancy/operations-ui': ['authoring', 'building-blocks/modules/operations-console'],
  '@archimancy/research': ['authoring', 'building-blocks/ai/research-search-retrieval'],
  '@archimancy/search': ['authoring', 'building-blocks/data/search'],
  '@archimancy/usage': ['authoring', 'building-blocks/modules/usage-quotas-costs'],
  '@archimancy/web-search': ['authoring', 'building-blocks/ai/research-search-retrieval'],
  '@archimancy/workspaces': ['authoring', 'building-blocks/identity/workspaces-and-multi-tenancy'],
  '@archimancy/client': ['authoring', 'building-blocks/data/queries-and-live-views'],
  '@archimancy/react': ['authoring', 'building-blocks/data/queries-and-live-views'],
  '@archimancy/server': ['authoring', 'building-blocks/interfaces/server-adapters'],
  '@archimancy/hono': ['authoring', 'building-blocks/interfaces/server-adapters'],
  '@archimancy/tanstack-start': ['authoring', 'building-blocks/interfaces/web-apps'],
  '@archimancy/vite': ['authoring', 'building-blocks/interfaces/web-apps'],
  '@archimancy/runtimes': ['runtimes', 'runtimes/overview'],
  '@archimancy/runtime': ['runtimes', 'runtimes/build-your-own'],
  '@archimancy/runtime-contract': ['runtimes', 'runtimes/operator'],
  '@archimancy/runtime-satellite': ['runtimes', 'runtimes/satellite'],
  '@archimancy/billing-stripe': ['providers', 'building-blocks/modules/billing-plans-entitlements'],
  '@archimancy/browser-process': ['providers', 'building-blocks/ai/browser-actors'],
  '@archimancy/celld-operator': ['providers', 'building-blocks/behavior/actors'],
  '@archimancy/identity-ory': ['providers', 'building-blocks/identity/identity-sessions-oauth'],
  '@archimancy/identity-postgres': ['providers', 'building-blocks/identity/identity-sessions-oauth'],
  '@archimancy/notifications-smtp': ['providers', 'building-blocks/interfaces/notifications-and-email'],
  '@archimancy/runtime-agent-substrate': ['providers', 'building-blocks/behavior/actors'],
  '@archimancy/runtime-ai': ['providers', 'building-blocks/ai/models-and-tools'],
  '@archimancy/runtime-aws': ['providers', 'runtimes/aws-eks'],
  '@archimancy/runtime-celld': ['providers', 'building-blocks/behavior/actors'],
  '@archimancy/runtime-duckdb': ['providers', 'building-blocks/data/analytics-and-lakehouse'],
  '@archimancy/runtime-hatchet': ['providers', 'building-blocks/behavior/workflows'],
  '@archimancy/runtime-kubernetes': ['providers', 'deploy/kubernetes'],
  '@archimancy/runtime-nats': ['providers', 'building-blocks/behavior/events-streams-and-feeds'],
  '@archimancy/runtime-opensearch': ['providers', 'building-blocks/data/search'],
  '@archimancy/runtime-otel': ['providers', 'operate/observability'],
  '@archimancy/runtime-postgres': ['providers', 'building-blocks/data/models-and-migrations'],
  '@archimancy/runtime-rivet': ['providers', 'building-blocks/behavior/actors'],
  '@archimancy/runtime-s3': ['providers', 'building-blocks/data/object-storage-and-artifacts'],
  '@archimancy/web-retrieval-http': ['providers', 'building-blocks/ai/research-search-retrieval'],
  '@archimancy/web-search-searxng': ['providers', 'building-blocks/ai/research-search-retrieval'],
  '@archimancy/cli': ['tooling', 'reference/cli'],
  'create-archimancy': ['tooling', 'learn/start-here/choose-a-starting-point'],
  '@archimancy/start-agentic': ['tooling', 'learn/starters/agentic-start'],
  '@archimancy/compiler': ['tooling', 'learn/start-here/how-it-works'],
  '@archimancy/deployment-alchemy': ['tooling', 'deploy/read-a-deployment-plan'],
  '@archimancy/deployment-compiler': ['tooling', 'deploy/read-a-deployment-plan'],
  '@archimancy/deployment-contract': ['tooling', 'deploy/read-a-deployment-plan'],
  '@archimancy/deployment-typekro': ['tooling', 'building-blocks/lifecycle/kubernetes-resources-with-typekro'],
  '@archimancy/typekro-adapter': ['tooling', 'building-blocks/lifecycle/kubernetes-resources-with-typekro'],
  '@archimancy/deployment-provider-kubernetes': ['tooling', 'deploy/kubernetes'],
  '@archimancy/deployment-provider-oci': ['tooling', 'deploy/container-images'],
  '@archimancy/deployment-provider-harbor': ['tooling', 'deploy/container-images'],
  '@archimancy/typetainer': ['tooling', 'deploy/container-images'],
  '@archimancy/testing': ['tooling', 'test/journeys'],
  '@archimancy/dev': ['tooling', 'agents/authoring-skill'],
  '@archimancy/studio': ['tooling', 'agents/build-with-your-agent'],
  '@archimancy/biomancy': ['tooling', 'learn/develop/biomancy'],
};

function importPath(pkg, entrypoint) {
  return entrypoint === '.' ? pkg : `${pkg}/${entrypoint.replace(/^\.\//u, '')}`;
}

function entrypointMaturity(entrypoint) {
  return entrypoint.contract?.maturity;
}

export function renderPackages() {
  const contract = readJson('docs/v0.9-public-contract.json');
  const packages = contract.packages.filter(entry => !undocumentedPackages.has(entry.name));
  const missing = packages.filter(entry => !catalog[entry.name]).map(entry => entry.name);
  const stale = Object.keys(catalog).filter(name => !packages.some(entry => entry.name === name));
  if (missing.length || stale.length) {
    throw new Error(`Package catalog is out of date. Add: ${missing.join(', ') || 'none'}. Remove: ${stale.join(', ') || 'none'}.`);
  }

  const lines = [
    frontmatter('Packages', 'Use this page to find the Archimancy package for a job, its maturity and its import paths.'),
    'import { Aside } from \'@astrojs/starlight/components\';',
    '',
    `Archimancy ${contract.release} ships ${packages.length} packages. This page lists each one with what it is for,`,
    'its maturity and the import paths it exports, grouped by what you use it for. Most applications import',
    '`@archimancy/archimancy` and `@archimancy/runtimes`, use the `archimancy` CLI, and let a profile pick the providers.',
    '',
    generatedNote('`docs/v0.9-public-contract.json`'),
    '',
    `Maturity labels are explained in [Public contracts](${docsBase}/reference/public-contracts/#maturity-labels).`,
    'An entry point marked with its own maturity differs from its package.',
    '',
  ];

  for (const group of groups) {
    const members = packages
      .filter(entry => catalog[entry.name][0] === group.id)
      .sort((left, right) => left.name.localeCompare(right.name));
    lines.push(`## ${group.title}`, '', group.intro, '');
    lines.push(table(['Package', 'Use it for', 'Maturity'], members.map(entry => [
      `[${code(entry.name)}](#${anchor(entry.name)})`,
      text(entry.description),
      maturity(entry.contract.maturity),
    ])));
    lines.push('');
    for (const entry of members) {
      const [, slug] = catalog[entry.name];
      lines.push(`### ${entry.name}`, '');
      lines.push(text(entry.description), '');
      lines.push(`- **Maturity:** ${maturity(entry.contract.maturity)}`);
      if (slug) lines.push(`- **Documented in:** [${pageTitle(slug)}](${docsBase}/${slug}/)`);
      if (entry.commands.length) lines.push(`- **Commands:** ${entry.commands.map(code).join(', ')}`);
      const entrypoints = [...entry.entrypoints].sort((left, right) => left.name.localeCompare(right.name));
      if (entrypoints.length) {
        const formatted = entrypoints.map(point => {
          const own = entrypointMaturity(point);
          return own && own !== entry.contract.maturity
            ? `${code(importPath(entry.name, point.name))} (${maturity(own)})`
            : code(importPath(entry.name, point.name));
        });
        lines.push(`- **Import paths (${entrypoints.length}):** ${formatted.join(', ')}`);
      }
      lines.push('');
    }
  }

  lines.push(
    '<Aside type="note">',
    'No `internal/*` path is part of any package contract. Import only the paths listed here.',
    '</Aside>',
    '',
  );
  return lines.join('\n');
}

// Starlight derives heading anchors from the text: lower-case, punctuation removed, spaces to dashes.
function anchor(name) {
  return name.toLowerCase().replace(/[^a-z0-9 -]/gu, '').replace(/ /gu, '-');
}

function pageTitle(slug) {
  const source = readFileSyncSafe(`docs-site/src/content/docs/${slug}.mdx`);
  const match = /^title:\s*"?(.+?)"?\s*$/mu.exec(source ?? '');
  if (!match) throw new Error(`No page at docs-site/src/content/docs/${slug}.mdx.`);
  return match[1];
}


function readFileSyncSafe(path) {
  const full = join(root, path);
  return existsSync(full) ? readFileSync(full, 'utf8') : undefined;
}
