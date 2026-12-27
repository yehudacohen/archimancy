// Generates about/built-on.mdx from scripts/infrastructure-pins.json, workspace package manifests, and the AWS EKS
// release train so every pinned version, link, and license stays strictly in sync with repository dependencies.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { frontmatter, generatedNote, link, readJson, readText, root, table, text } from './shared.mjs';

function cleanVersion(range) {
  if (!range) return undefined;
  return String(range).replace(/^[~^>=<]+/u, '').trim();
}

function collectDependencyVersions() {
  const rootPkg = readJson('package.json');
  const docsPkg = readJson('docs-site/package.json');
  const versions = new Map();

  const record = (map, priority = false) => {
    for (const [name, value] of Object.entries(map ?? {})) {
      if (typeof value !== 'string' || value.startsWith('workspace:') || value.startsWith('file:')) continue;
      if (priority || !versions.has(name)) versions.set(name, cleanVersion(value));
    }
  };

  // Explicit overrides and root/docs pins take priority; workspace packages fill the rest.
  record(rootPkg.overrides, true);
  record(rootPkg.dependencies, false);
  record(rootPkg.devDependencies, false);
  record(docsPkg.dependencies, false);
  record(docsPkg.devDependencies, false);

  const packagesDir = join(root, 'packages');
  for (const entry of readdirSync(packagesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    let pkg;
    try {
      pkg = readJson(join('packages', entry.name, 'package.json'));
    } catch {
      continue;
    }
    if (pkg.name && pkg.version && !versions.has(pkg.name)) versions.set(pkg.name, cleanVersion(pkg.version));
    record(pkg.dependencies, false);
    record(pkg.devDependencies, false);
  }

  // Prefer exact pinned versions over caret ranges when a workspace package specifies an exact pin.
  for (const entry of readdirSync(packagesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    let pkg;
    try {
      pkg = readJson(join('packages', entry.name, 'package.json'));
    } catch {
      continue;
    }
    for (const bucket of [pkg.dependencies, pkg.devDependencies]) {
      for (const [name, value] of Object.entries(bucket ?? {})) {
        if (typeof value !== 'string' || value.startsWith('workspace:') || value.startsWith('file:')) continue;
        if (!/^[~^>=<]/u.test(value) && !rootPkg.overrides?.[name]) {
          versions.set(name, value.trim());
        }
      }
    }
  }

  const bunVersion = typeof rootPkg.packageManager === 'string'
    ? rootPkg.packageManager.replace(/^bun@/u, '')
    : undefined;
  if (bunVersion) versions.set('bun', bunVersion);
  return versions;
}

function readAwsReleaseTrain() {
  const source = readText('packages/runtimes/src/aws-eks.ts');
  const defaultRelease = source.match(/options\.release\s*\?\?\s*'([^']+)'/u)?.[1];
  if (!defaultRelease) throw new Error('Could not read default AWS EKS release train from aws-eks.ts');
  const blockMatch = source.match(new RegExp(`'${defaultRelease.replace('.', '\\.')}':\\s*Object\\.freeze<[^>]+>\\(\\{([\\s\\S]*?)\\}\\)`, 'u'));
  if (!blockMatch) throw new Error(`Could not read AWS EKS release train block for ${defaultRelease}`);
  const block = blockMatch[1];
  const field = (name) => {
    const match = block.match(new RegExp(`${name}:\\s*'([^']+)'`, 'u'));
    if (!match) throw new Error(`Missing release train field ${name} in aws-eks.ts`);
    return match[1];
  };
  const cnpgPostgresImage = field('cnpgPostgresImage');
  const cnpgPostgresVersion = cnpgPostgresImage.match(/:(\d+\.\d+)/u)?.[1] ?? cnpgPostgresImage;
  return {
    release: defaultRelease,
    eksVersion: field('eksVersion'),
    fluxVersion: field('fluxVersion'),
    certManagerChartVersion: field('certManagerChartVersion'),
    externalDnsChartVersion: field('externalDnsChartVersion'),
    externalSecretsChartVersion: field('externalSecretsChartVersion'),
    karpenterChartVersion: field('karpenterChartVersion'),
    cnpgChartVersion: field('cnpgChartVersion'),
    cnpgPostgresVersion,
    natsChartVersion: field('natsChartVersion'),
  };
}

function readHatchetPins() {
  const source = readText('packages/deployment-contract/src/local-hatchet-plan.ts');
  const serverVersion = source.match(/localHatchetServerVersion\s*=\s*'([^']+)'/u)?.[1];
  const chartVersion = source.match(/localHatchetChartVersion\s*=\s*'([^']+)'/u)?.[1];
  if (!serverVersion || !chartVersion) throw new Error('Could not read Hatchet pins from local-hatchet-plan.ts');
  return { serverVersion, chartVersion };
}

export function renderBuiltOn() {
  const pinsDoc = readJson('scripts/infrastructure-pins.json');
  const pin = (id) => {
    const found = pinsDoc.pins.find(entry => entry.id === id);
    if (!found) throw new Error(`Missing infrastructure pin ${id} in scripts/infrastructure-pins.json`);
    return found.version;
  };
  const deps = collectDependencyVersions();
  const dep = (name) => {
    const value = deps.get(name);
    if (!value) throw new Error(`Missing workspace dependency version for ${name}`);
    return text(value);
  };
  const aws = readAwsReleaseTrain();
  const hatchet = readHatchetPins();

  const localPg = pin('postgres-17-image').replace(/-alpine$/u, '');
  const localNats = pin('nats-jetstream-local').replace(/-alpine$/u, '');
  const rivetEngine = pin('rivet-engine-local');

  const otherRuntimeRows = [
    ['[Valkey](https://valkey.io)', 'Online index store for projections (`IndexStore.valkey`)', pin('valkey'), 'BSD-3-Clause'],
    ['[ClickHouse](https://clickhouse.com)', 'Analytical database (`Analytics.clickHouse`)', pin('clickhouse-analytical'), 'Apache-2.0'],
    ['[OpenSearch](https://opensearch.org)', 'Search indexes (`Search.openSearch`, beta)', '—', 'Apache-2.0'],
    ['[SearXNG](https://github.com/searxng/searxng)', 'Web search for agents (`@archimancy/web-search-searxng`)', '—', 'AGPL-3.0'],
    [
      '[Envoy Gateway](https://gateway.envoyproxy.io) and [Envoy AI Gateway](https://aigateway.envoyproxy.io)',
      'Ingress on AWS EKS; model routing in the Agentic Start',
      `${pin('envoy-gateway')}; ${pin('envoy-ai-gateway')}`,
      'Apache-2.0',
    ],
    [
      '[Flux](https://fluxcd.io), [cert-manager](https://cert-manager.io), [ExternalDNS](https://github.com/kubernetes-sigs/external-dns), [External Secrets](https://external-secrets.io), [Karpenter](https://karpenter.sh)',
      'The AWS EKS platform: delivery, certificates, DNS, secrets and node capacity',
      `${aws.fluxVersion}, ${aws.certManagerChartVersion}, ${aws.externalDnsChartVersion}, ${aws.externalSecretsChartVersion}, ${aws.karpenterChartVersion}`,
      'Apache-2.0',
    ],
    ['[OpenTelemetry](https://opentelemetry.io)', 'Instrumentation and OTLP export (`@archimancy/runtime-otel`)', '—', 'Apache-2.0'],
    ['[Node.js](https://nodejs.org)', 'The runtime image of every application workload', pin('node-runtime-image'), 'MIT'],
  ];

  const libraryRows = [
    [`${link('Biomancy', 'learn/develop/biomancy')} (\`@archimancy/biomancy\`, beta)`, 'Replacing changed code in a running Local process', dep('@archimancy/biomancy'), 'Apache-2.0'],
    ['[Drizzle ORM](https://orm.drizzle.team)', 'Tables, models and migrations', dep('drizzle-orm'), 'Apache-2.0'],
    ['[ArkType](https://arktype.io)', 'Runtime types for inputs, outputs and events', dep('arktype'), 'MIT'],
    ['[Effect](https://effect.website)', 'The deployment packages that drive Alchemy, and Biomancy', dep('effect'), 'MIT'],
    ['[TanStack Start](https://tanstack.com/start)', 'Web applications and the Agentic Start', dep('@tanstack/react-start'), 'MIT'],
    ['[React](https://react.dev)', 'Client hooks and the operations console', dep('react'), 'MIT'],
    ['[Hono](https://hono.dev)', 'A server adapter (`@archimancy/hono`)', dep('hono'), 'MIT'],
    ['[Vite](https://vite.dev) and [esbuild](https://esbuild.github.io)', 'Building web applications and bundling workloads', `${dep('vite')}; ${dep('esbuild')}`, 'MIT'],
    ['[Postgres.js](https://github.com/porsager/postgres)', 'The PostgreSQL client', dep('postgres'), 'Unlicense'],
    ['[PGlite](https://pglite.dev)', 'In-process PostgreSQL for tests', dep('@electric-sql/pglite'), 'Apache-2.0'],
    ['[Bun](https://bun.sh)', 'Package manager and script runner', dep('bun'), 'MIT'],
    ['[Vitest](https://vitest.dev)', 'Tests', dep('vitest'), 'MIT'],
    ['[Biome](https://biomejs.dev)', 'Linting', dep('@biomejs/biome'), 'MIT or Apache-2.0'],
    ['[Rust](https://www.rust-lang.org)', 'The operator host', 'stable', 'MIT or Apache-2.0'],
    ['[Astro](https://astro.build) and [Starlight](https://starlight.astro.build)', 'This documentation site', `${dep('astro')}; ${dep('@astrojs/starlight')}`, 'MIT'],
  ];

  return [
    frontmatter(
      'Built on',
      'Use this page to see the open-source technologies Archimancy runs on and is built with, what each does for Archimancy, its pinned version and license.',
    ),
    "import { CardGrid, LinkCard } from '@astrojs/starlight/components';",
    '',
    'This page credits the open-source projects Archimancy stands on and states what each one does for your',
    'application: first the infrastructure your application runs on, then the libraries and tools Archimancy itself',
    'is built with. Each entry gives the version Archimancy v0.1 pins and its license.',
    '',
    'Your program never names these projects. For each environment, a',
    `${link('profile', 'reference/glossary#profile')} injects a ${link('runtime', 'reference/glossary#runtime')}`,
    'assembled from them, and the plan shows every provider before anything is created. Runtimes pin container',
    'images by digest.',
    '',
    generatedNote('the pinned infrastructure manifest, workspace package manifests and the AWS EKS release train'),
    '',
    '## Runtime infrastructure',
    '',
    'These are the technologies behind the providers a runtime selects. The featured ones come first, followed by',
    'the remaining optional providers and cluster components.',
    '',
    '### Rivet',
    '',
    '[Rivet](https://rivet.dev) is an engine for stateful actors and durable workflows. It is the default engine of',
    `the ${link('Local', 'runtimes/local')} and ${link('AWS EKS', 'runtimes/aws-eks')} runtimes: one Rivet engine`,
    'provides the actor runtime (`ActorRuntime.rivet`), the event log (`EventLog.rivet`) and the workflow engine',
    '(`WorkflowEngine.rivet`).',
    '',
    `- **Pinned:** engine image \`rivetdev/engine:${rivetEngine}\`, \`rivetkit\` ${dep('rivetkit')}`,
    '- **License:** Apache-2.0',
    '',
    '### PostgreSQL with CloudNativePG (CNPG)',
    '',
    '[PostgreSQL](https://www.postgresql.org) is the transactional database behind every model.',
    '[CloudNativePG](https://cloudnative-pg.io) is the Kubernetes operator that runs PostgreSQL clusters. Local',
    'runs one PostgreSQL container per declared database. On AWS EKS, each declared database is a database on the',
    'platform\'s shared CloudNativePG cluster. Hatchet keeps its own state in PostgreSQL as well.',
    '',
    `- **Pinned:** PostgreSQL ${localPg} (Local); PostgreSQL ${aws.cnpgPostgresVersion} and CNPG chart ${aws.cnpgChartVersion} (AWS EKS)`,
    '- **License:** PostgreSQL License; CloudNativePG Apache-2.0',
    '',
    '### NATS JetStream',
    '',
    '[NATS](https://nats.io) is a messaging system; JetStream is its persistence layer, with durable streams and',
    'consumers. Archimancy uses it as an event log (`EventLog.jetStream`) and as a queue. Local runs it when you',
    'choose the `hatchet-jetstream` engine; AWS EKS can bind the platform\'s NATS servers instead of Rivet.',
    '',
    `- **Pinned:** NATS server ${localNats} (Local); NATS chart ${aws.natsChartVersion} (AWS EKS); \`@nats-io/jetstream\` ${dep('@nats-io/jetstream')}`,
    '- **License:** Apache-2.0',
    '',
    '### Ory',
    '',
    '[Ory](https://www.ory.sh) Kratos manages identities and sign-in; Ory Hydra is an OAuth 2.0 and OpenID Connect',
    'server. `@archimancy/identity-ory` adapts them to the identity and OAuth capabilities. When your environments',
    'declare `identity`, the AWS EKS deploy installs both in your namespace. Local signs you in as a fixed local',
    'developer by default.',
    '',
    `- **Pinned:** Kratos and Hydra ${pin('ory-kratos-hydra')}`,
    '- **License:** Apache-2.0',
    '',
    '### Kubernetes',
    '',
    '[Kubernetes](https://kubernetes.io) runs containerized workloads. Archimancy compiles an application into',
    `Kubernetes resources for the ${link('Kubernetes', 'deploy/kubernetes')} and AWS EKS targets, and runs`,
    `${link('operators', 'runtimes/operator')} that reconcile custom resources.`,
    '',
    `- **Pinned:** EKS ${aws.eksVersion} in the AWS EKS ${link('release train', 'reference/glossary#release-train')} \`${aws.release}\`; \`@kubernetes/client-node\` ${pin('kubernetes-client-node')}`,
    '- **License:** Apache-2.0',
    '',
    '### DuckDB',
    '',
    '[DuckDB](https://duckdb.org) is an in-process analytical database. `@archimancy/runtime-duckdb` (beta) uses it',
    `to publish and query ${link('lakehouse datasets', 'building-blocks/data/analytics-and-lakehouse')} from files`,
    'on your machine or cold archives in object storage.',
    '',
    `- **Pinned:** \`@duckdb/node-api\` ${dep('@duckdb/node-api')}`,
    '- **License:** MIT',
    '',
    '### AWS',
    '',
    `[Amazon Web Services](https://aws.amazon.com) hosts the ${link('AWS EKS runtime', 'runtimes/aws-eks')}: an EKS`,
    'cluster on Graviton nodes, with Karpenter for spot capacity. Archimancy also provides adapters for Amazon S3',
    'object storage, S3 Tables lakehouse storage, SQS queues, Kinesis event logs, EventBridge Scheduler and Athena',
    'lakehouse queries (`@archimancy/runtime-aws`, beta).',
    '',
    `- **Pinned:** release train \`${aws.release}\`; \`@aws-sdk/client-s3\` ${dep('@aws-sdk/client-s3')}`,
    '- **License:** AWS services are proprietary; the AWS SDK for JavaScript is Apache-2.0',
    '',
    '### Hatchet',
    '',
    '[Hatchet](https://hatchet.run) is a durable task and workflow engine. Archimancy uses it as a workflow engine',
    '(`WorkflowEngine.hatchet`) and scheduler. Local runs Hatchet Lite with its own PostgreSQL when you choose the',
    '`hatchet-jetstream` engine; AWS EKS can bind the platform\'s Hatchet server.',
    '',
    `- **Pinned:** server ${hatchet.serverVersion}, chart ${hatchet.chartVersion}, \`@hatchet-dev/typescript-sdk\` ${dep('@hatchet-dev/typescript-sdk')}`,
    '- **License:** MIT',
    '',
    '### SeaweedFS',
    '',
    '[SeaweedFS](https://github.com/seaweedfs/seaweedfs) is a distributed file and object store with an S3 API.',
    'Local runs it in one container when you add object storage.',
    '',
    `- **Pinned:** ${pin('seaweedfs-local')}`,
    '- **License:** Apache-2.0',
    '',
    '### Other runtime technologies',
    '',
    'The remaining runtime technologies cover optional providers, the AWS EKS platform add-ons, and the base image',
    'every workload container runs in:',
    '',
    table(['Technology', 'What Archimancy uses it for', 'Pinned', 'License'], otherRuntimeRows),
    '',
    '## Built with',
    '',
    '### Alchemy',
    '',
    '[Alchemy](https://alchemy.run) is infrastructure as code in TypeScript. Archimancy deploys through Alchemy v2:',
    'every resource an application owns, from a Local container to a cloud bucket, shares one Alchemy lifecycle, so',
    'plan, apply, upgrade and destroy work the same way everywhere.',
    '',
    `- **Pinned:** \`alchemy\` ${dep('alchemy')}`,
    '- **License:** Apache-2.0',
    '',
    '### TypeKro',
    '',
    '[TypeKro](https://typekro.run) writes Kubernetes resources and compositions as typed TypeScript. Archimancy',
    'emits its Kubernetes resources through TypeKro, under Alchemy, and you use it directly for',
    `${link('Kubernetes resources', 'building-blocks/lifecycle/kubernetes-resources-with-typekro')}.`,
    '',
    `- **Pinned:** \`typekro\` ${pin('typekro')}`,
    '- **License:** Apache-2.0',
    '',
    '### Libraries and tools',
    '',
    'The libraries and build tools behind Archimancy itself, from the ORM under models to the toolchain that builds',
    'this site:',
    '',
    table(['Project', 'What Archimancy uses it for', 'Version', 'License'], libraryRows),
    '',
    '## Next',
    '',
    '<CardGrid>',
    '  <LinkCard title="Runtimes" description="Which providers each runtime selects, and how to change them." href="/runtimes/overview/" />',
    '  <LinkCard title="Provider catalog" description="Every provider, its maturity and what it adds." href="/reference/provider-catalog/" />',
    '  <LinkCard title="License and security" description="The Archimancy license and how to report a vulnerability." href="/about/license-and-security/" />',
    '</CardGrid>',
  ].join('\n');
}
