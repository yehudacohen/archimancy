// Renders reference/configuration.mdx.
//
// Brief: every option of defineEnvironments, defineLocalRuntime and defineAwsEksRuntime, and every environment
// variable the public packages read. Option names, optionality and types are read from the TypeScript
// interfaces in packages/runtimes/src; the effect and default of each option are written below and checked
// against those interfaces, so a new or removed option fails generation. Environment variables come from
// `environmentVariables` in docs/v0.9-public-contract.json. The contract records who sets each one and the
// description of each user setting, declared where the variable is read (scripts/public-environment-variables.ts);
// the page describes the user settings and names the variables Archimancy sets. The contract's source paths are
// never printed.
import ts from 'typescript';
import { code, docsBase, frontmatter, generatedNote, maturity, readJson, readText, sortBy, table, undocumentedPackages } from './shared.mjs';

const sources = ['packages/runtimes/src/environments.ts', 'packages/runtimes/src/local.ts', 'packages/runtimes/src/aws-eks.ts'];

const objectStorageRefused = 'Refused when Local starts, with `LOCAL_OBJECT_STORAGE_CONFIGURATION_UNSUPPORTED`. Add object storage through `providers` instead.';

// [default, effect] for every option. Keys are `Interface.member`.
const options = {
  'DefineEnvironmentsConfig.databases': ['(required)', 'Database ids, at least one. Each id is a DNS label; every environment binds a database for each.'],
  'DefineEnvironmentsConfig.identity': ['none', 'Declares sign-in with an identity schema. See `identity` below.'],
  'DefineEnvironmentsConfig.secrets': ['none', 'Logical secrets by name, as references (`secretRef`, `envSecretRef`, `awsSecretRef`, `generatedSecretRef`) or declarations with `keys`.'],
  'DefineEnvironmentsConfig.objects': ['none', 'Declares object storage. See `objects` below.'],
  'DefineEnvironmentsConfig.local': ['none', 'The environment named `local`, usually `defineLocalRuntime()`.'],
  'DefineEnvironmentsConfig.staging': ['none', 'The environment named `staging`, usually `defineAwsEksRuntime()`.'],
  'DefineEnvironmentsConfig.production': ['none', 'The environment named `production`, usually `defineAwsEksRuntime()`.'],
  'DefineEnvironmentsConfig.environments': ['none', 'More environments by name. At least one environment must be defined across all four keys; names must be unique DNS labels.'],
  'RuntimeIdentityParityDeclaration.schema': ['(required)', 'The identity schema, a non-empty string. Every environment uses the same one.'],
  'RuntimeIdentityParityDeclaration.provider': ['Local: `deterministic`; AWS EKS: `ory`', '`custom` makes the runtime select no identity provider, so you provide one yourself.'],
  'RuntimeObjectsParityDeclaration.enabled': ['`false`', `Turns on object storage in Local. ${objectStorageRefused}`],
  'RuntimeObjectsParityDeclaration.bucket': ['`<app>-<profile>-objects` on Local', 'Bucket name. AWS EKS uses it when `defineAwsEksRuntime({ objects })` is not set.'],
  'LocalRuntimeVariantOptions.engine': ['`rivet`', '`rivet` runs actors, workflows and the event log on one Rivet engine; `hatchet-jetstream` uses in-process actors, Hatchet and NATS JetStream.'],
  'LocalRuntimeVariantOptions.postgres': ['see `postgres` below', 'PostgreSQL settings, merged one level deep over the defaults.'],
  'LocalRuntimeVariantOptions.ports': ['derived from the application and profile names', 'Host ports, merged one level deep. See `ports` below.'],
  'LocalRuntimeVariantOptions.s3': ['off', objectStorageRefused],
  'LocalRuntimeVariantOptions.fragments': ['none', 'Profile fragments added to the profile. They add capabilities; they cannot replace one Local selected.'],
  'LocalRuntimeVariantOptions.providers': ['none', 'Called with the profile builder after Local selects its providers, to add more.'],
  'DefineLocalRuntimeOptions.databases': ['none', 'Must equal `defineEnvironments({ databases })` when set; a check, not a setting.'],
  'DefineLocalRuntimeOptions.identitySchema': ['none', 'Must equal `defineEnvironments({ identity: { schema } })` when set; a check, not a setting.'],
  'DefineLocalRuntimeOptions.variants': ['none', 'More Local profiles, each named `<environment>-<variant>`. A variant inherits what it leaves out; its `fragments` and `providers` replace the base ones.'],
  'LocalPostgresSectionOptions.context': ['`orbstack`', 'Docker context for every container Local runs.'],
  'LocalPostgresSectionOptions.image': ['PostgreSQL 17, pinned by digest', 'Image; must end in `@sha256:<digest>`.'],
  'LocalPostgresSectionOptions.maxConnections': ['`500`', 'Server connection limit, 20 to 5000.'],
  'LocalPostgresSectionOptions.containerName': ['`archimancy-<app>-<profile>-postgres`', 'Container name of the first database.'],
  'LocalPostgresSectionOptions.volumeName': ['`archimancy-<app>-<profile>-data`', 'Volume of the first database.'],
  'LocalPostgresSectionOptions.ownerRole': ['`archimancy`', 'Owner role of database branches.'],
  'LocalRuntimePorts.postgres': ['derived', 'Host port of the first database. Further databases use this port + 100 + their index.'],
  'LocalRuntimePorts.app': ['derived', 'Reported by `explain()`; the application listens on its `ApplicationHost` port.'],
  'LocalS3SectionOptions.enabled': ['`false`', objectStorageRefused],
  'LocalS3SectionOptions.bucket': ['`<app>-<profile>-objects`', objectStorageRefused],
  'LocalS3SectionOptions.region': ['`us-east-1`', objectStorageRefused],
  'LocalS3SectionOptions.prefix': ['none', objectStorageRefused],
  'LocalS3SectionOptions.storageSize': ['none (a plain Docker volume)', objectStorageRefused],
  'DefineAwsEksRuntimeOptions.environment': ['(required)', 'Platform environment this product runs in, such as `staging` or `prod`. A DNS label.'],
  'DefineAwsEksRuntimeOptions.release': ['`2026.12`', 'Release train: the pinned versions of EKS, Envoy Gateway, CloudNativePG, Rivet and Hatchet that `explain()` reports.'],
  'DefineAwsEksRuntimeOptions.product': ['the application name', 'Product name on the shared platform. A DNS label.'],
  'DefineAwsEksRuntimeOptions.bindings': ['none', 'The platform\'s published bindings for this product, as an object or a JSON string. Without bindings, only the `ApplicationHost` is selected.'],
  'DefineAwsEksRuntimeOptions.bindingsEnv': ['none', 'Name of an environment variable holding the bindings as JSON. Used when `bindings` is not set.'],
  'DefineAwsEksRuntimeOptions.uses': ['none', 'Shared platform services the product\'s workloads call. An unnamed `workflowEngine` is the platform\'s Rivet engine, which also requests `actorRuntime: \'rivet\'`; `workflowEngine: \'hatchet\'` selects the platform\'s Hatchet tenant.'],
  'DefineAwsEksRuntimeOptions.databases': ['none', 'Must equal `defineEnvironments({ databases })` when set; a check, not a setting.'],
  'DefineAwsEksRuntimeOptions.identitySchema': ['none', 'Must equal `defineEnvironments({ identity: { schema } })` when set; a check, not a setting.'],
  'DefineAwsEksRuntimeOptions.objects': ['`defineEnvironments({ objects })`', 'The retained bucket the platform publishes for objects, reached through Pod Identity.'],
  'DefineAwsEksRuntimeOptions.lakehouse': ['none', 'An S3 Tables bucket and namespace for Iceberg lakehouse tables.'],
  'DefineAwsEksRuntimeOptions.repository': ['none', 'The ECR repository the platform publishes for this product.'],
  'DefineAwsEksRuntimeOptions.email': ['none', 'Transactional sending identity in the product\'s own hosted zone.'],
  'DefineAwsEksRuntimeOptions.inbox': ['none', 'Inbound mail on a product zone through the shared SES inbox.'],
  'DefineAwsEksRuntimeOptions.internetEgress': ['none', 'Allows HTTPS egress to the internet. Instance metadata and private ranges stay blocked.'],
  'DefineAwsEksRuntimeOptions.setupJobs': ['none', 'Jobs that run once per deploy, after the product\'s workloads roll out.'],
  'DefineAwsEksRuntimeOptions.quota': ['none', 'Namespace quota: `cpu`, `memory`, `pods`.'],
  'DefineAwsEksRuntimeOptions.machineIdentity': ['none', 'Machine identities this product supplies to or accepts from other products.'],
  'DefineAwsEksRuntimeOptions.branchSnapshotMethod': ['`volumeSnapshot`', 'How `database.branch()` copies a CloudNativePG database: `volumeSnapshot` or `barmanObjectStore`.'],
  'DefineAwsEksRuntimeOptions.backupBucket': ['none', 'Backup bucket used by `barmanObjectStore` branching.'],
  'DefineAwsEksRuntimeOptions.fragments': ['none', 'Profile fragments added to the profile.'],
  'DefineAwsEksRuntimeOptions.providers': ['none', 'Called with the profile builder and the bindings, to add providers.'],
};

const sections = [
  {
    title: 'defineEnvironments',
    intro: '`defineEnvironments(application, config)` from `@archimancy/runtimes` declares what every environment shares and the environments themselves. Each environment becomes a profile with the same name.',
    interfaces: [
      ['DefineEnvironmentsConfig', 'config'],
      ['RuntimeIdentityParityDeclaration', 'identity'],
      ['RuntimeObjectsParityDeclaration', 'objects'],
    ],
  },
  {
    title: 'defineLocalRuntime',
    intro: `\`defineLocalRuntime(options)\` from \`@archimancy/runtimes\` runs the environment on your machine. See the [Local runtime](${docsBase}/runtimes/local/).`,
    interfaces: [
      ['DefineLocalRuntimeOptions', 'options'],
      ['LocalPostgresSectionOptions', 'postgres'],
      ['LocalRuntimePorts', 'ports'],
      ['LocalS3SectionOptions', 's3'],
    ],
  },
  {
    title: 'defineAwsEksRuntime',
    intro: `\`defineAwsEksRuntime(options)\` from \`@archimancy/runtimes\` binds the environment to a product on a shared AWS EKS platform. See the [AWS EKS runtime](${docsBase}/runtimes/aws-eks/).`,
    interfaces: [['DefineAwsEksRuntimeOptions', 'options']],
  },
];

function parseInterfaces() {
  const interfaces = new Map();
  for (const path of sources) {
    const file = ts.createSourceFile(path, readText(path), ts.ScriptTarget.Latest, true);
    file.forEachChild(node => {
      if (!ts.isInterfaceDeclaration(node)) return;
      interfaces.set(node.name.text, {
        heritage: (node.heritageClauses ?? []).flatMap(clause => clause.types.map(type => type.expression.getText(file))),
        members: node.members.filter(ts.isPropertySignature).map(member => ({
          name: member.name.getText(file),
          optional: Boolean(member.questionToken),
          type: member.type ? member.type.getText(file).replace(/\s+/gu, ' ') : 'unknown',
        })),
      });
    });
  }
  return interfaces;
}

function membersOf(interfaces, name) {
  const declaration = interfaces.get(name);
  if (!declaration) throw new Error(`Interface ${name} is no longer in packages/runtimes/src.`);
  const inherited = declaration.heritage.flatMap(parent => membersOf(interfaces, parent));
  return [...inherited, ...declaration.members.map(member => ({ ...member, owner: name }))];
}

function optionTables(interfaces) {
  const used = new Set();
  const lines = [];
  for (const section of sections) {
    lines.push(`## ${section.title}`, '', section.intro, '');
    for (const [name, label] of section.interfaces) {
      if (label !== 'config' && label !== 'options') lines.push(`### ${label}`, '');
      const rows = membersOf(interfaces, name).map(member => {
        const key = `${member.owner}.${member.name}`;
        const curated = options[key];
        if (!curated) throw new Error(`Option ${key} has no description in scripts/reference/configuration.mjs.`);
        used.add(key);
        return [code(member.name), code(member.type), curated[0], curated[1]];
      });
      lines.push(table(['Option', 'Type', 'Default', 'Effect'], rows), '');
    }
  }
  const stale = Object.keys(options).filter(key => !used.has(key));
  if (stale.length) throw new Error(`Options no longer in source: ${stale.join(', ')}.`);
  return lines;
}

function documented(owners) {
  return owners.filter(name => !undocumentedPackages.has(name));
}

export function renderConfiguration() {
  const contract = readJson('docs/v0.9-public-contract.json');
  const variables = contract.environmentVariables.filter(entry => documented(entry.owners).length > 0);
  const settings = variables.filter(entry => entry.audience === 'user');
  const set = variables.filter(entry => entry.audience === 'runtime');
  const unknown = variables.filter(entry => entry.audience !== 'user' && entry.audience !== 'runtime');
  if (unknown.length) throw new Error(`Variables without an audience in the contract: ${unknown.map(entry => entry.name).join(', ')}. Run bun run generate:v09:public-contracts.`);
  const undescribed = settings.filter(entry => !entry.description?.trim());
  if (undescribed.length) {
    throw new Error(`User settings without a description: ${undescribed.map(entry => entry.name).join(', ')}. Describe each in its \`@environment user NAME: description\` comment where it is read (scripts/public-environment-variables.ts), then run bun run generate:v09:public-contracts.`);
  }

  const lines = [
    frontmatter('Configuration and environment variables', 'Use this page to look up an option of defineEnvironments or a runtime, or an environment variable you can set.'),
    "import { Code } from '@astrojs/starlight/components';",
    "import environments from '../../../../examples/reference/configuration/environments.ts?raw';",
    '',
    'This page lists every option of `defineEnvironments`, `defineLocalRuntime` and `defineAwsEksRuntime`, and every',
    'environment variable you can set. For how environments become profiles, see',
    `[Environments, profiles and installations](${docsBase}/runtimes/environments-profiles-installations/).`,
    '',
    generatedNote('the option interfaces of the runtimes package and `docs/v0.9-public-contract.json`'),
    '',
    'Every option below goes in `src/environments.ts`. This complete example uses a few of them:',
    '',
    '<Code code={environments} lang="ts" title="src/environments.ts" />',
    '',
    ...optionTables(parseInterfaces()),
    '## Environment variables you set',
    '',
    'These variables change what the CLI, the compiler and the tools they start do. Set them in your shell or your CI.',
    'Maturity is the variable\'s entry in the',
    `[public contract](${docsBase}/reference/public-contracts/).`,
    '',
    table(['Variable', 'Read by', 'Maturity', 'Effect'], sortBy(settings, entry => entry.name).map(entry => [
      code(entry.name),
      documented(entry.settingOwners).map(code).join(', '),
      maturity(entry.maturity),
      entry.description,
    ])),
    '',
    '## Variables Archimancy sets',
    '',
    'Archimancy reads these only inside the processes it starts: workloads, the Vite server of `archimancy dev` and the',
    'CLI\'s own child processes. Archimancy writes the environment of those processes, and Kubernetes and Amazon ECS add',
    'platform variables such as `KUBERNETES_SERVICE_HOST`. Don\'t set them yourself; they are listed so you can',
    'recognize them when you inspect a running process.',
    '',
    sortBy(set, entry => entry.name).map(entry => code(entry.name)).join(', '),
    '',
  ];
  return lines.join('\n');
}
