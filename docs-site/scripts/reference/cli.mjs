// Renders reference/cli.mdx from the built archimancy CLI (packages/cli/dist) and the public contract.
//
// Brief: every command, argument, option and exit code. Commands, arguments, options and defaults come from
// the Commander program the real CLI builds, so the page cannot drift from `--help`. Maturity and required
// options are cross-checked against docs/v0.9-public-contract.json. Each command has one example below; the
// generator fails when an example uses an option the command does not have, or when a command has none.
// create-archimancy has no --help; its options are listed from packages/create-archimancy/src/cli-args.ts and
// checked against that file, and its template list is real output of `--list-templates` run from source.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { code, docsBase, frontmatter, generatedNote, maturity, readJson, readText, root, site, table, text } from './shared.mjs';

const cliModule = join(root, 'packages/cli/dist/cli.js');
const explainExample = 'SCHEMA_UNSUPPORTED';

const examples = {
  access: 'archimancy access --profile platform --environment staging',
  audit: 'archimancy audit --require-rls --strict-public-reads',
  build: 'archimancy build src/application.ts --profile production',
  delete: 'archimancy delete --profile production --context my-cluster',
  deploy: 'archimancy deploy src/application.ts --profile production --context my-cluster',
  destroy: 'archimancy destroy --profile production --context my-cluster',
  dev: 'archimancy dev --profile local',
  doctor: 'archimancy doctor --context my-cluster',
  explain: `archimancy explain ${explainExample}`,
  'operator bootstrap': 'archimancy operator bootstrap --issuer https://id.example.com --subject 3f2a9c1e --reason "first support lead"',
  'operator break-glass': 'archimancy operator break-glass --issuer https://id.example.com --subject 3f2a9c1e --reason "restore routing" --incident INC-142 --expires-in 2h --acknowledge "exceptional production access"',
  'operator revoke': 'archimancy operator revoke --issuer https://id.example.com --subject 3f2a9c1e --reason "left the team"',
  'outbox dismiss-unrecoverable': 'archimancy outbox dismiss-unrecoverable --context my-cluster --namespace my-app --dry-run',
  'outbox retry-refused': 'archimancy outbox retry-refused --context my-cluster --namespace my-app --transient-only --dry-run',
  plan: 'archimancy plan src/application.ts --profile production --format json',
  'plan-fixture-publish': 'archimancy plan-fixture-publish ./plan-fixture s3://my-fixtures/plans --account-id 123456789012 --region us-east-1',
  'platform-outputs': 'archimancy platform-outputs arn:aws:ssm:us-east-1:123456789012:parameter/platform/outputs --aws-profile platform-reader --out platform-outputs.json',
  'postgres-backups': 'archimancy postgres-backups --profile platform',
  'release-lease': 'archimancy release-lease --profile platform',
  'replay inspect': 'archimancy replay inspect replay.json --json',
  'satellite build': 'archimancy satellite build kiosk --mode binary',
  size: 'archimancy size --namespace support-inbox-production --dry-run',
  'start update': 'archimancy start update --check',
  'state import': 'archimancy state import --aws-profile deployer --state-bucket my-state --state-prefix products/support-inbox/production --dry-run',
  status: 'archimancy status --profile production --context my-cluster',
  'studio branch': 'archimancy studio branch --name try-routing --from local',
  'studio status': 'archimancy studio status --json',
  test: 'archimancy test src/tickets.test.ts',
};

// Exit codes set in packages/cli/src: cli-implementation.ts (runCli), bin.ts (signal forwarding) and the
// commands that return 2 or 3 for refused input or a platform that is not current.
const exitCodes = [
  ['0', 'The command succeeded, or printed help.'],
  ['1', 'The command failed, or Commander rejected the arguments (unknown option, missing value or required option). The message names the problem; most start with a diagnostic code.'],
  ['2', 'The input was refused before any work started: `dev --admit-only` or `plan --admit-only` with options they do not accept, an invalid `size` source or missing namespace, a malformed `platform-outputs` parameter ARN, or a platform or product deploy that is not approved or is missing its inputs.'],
  ['3', '`status` for a platform application: the platform is not applied, or its state differs from the current plan.'],
  ['130', 'Interrupted with Ctrl-C (SIGINT) while Bun handed the command to Node.'],
  ['143', 'Terminated (SIGTERM) while Bun handed the command to Node.'],
];

// create-archimancy options, from packages/create-archimancy/src/cli-args.ts and bin.ts.
const createOptions = [
  ['`<project-name>`', 'Directory to create; also the package name. Required.'],
  ['`--template <id>`, `-t <id>`', 'Starter to create. Without it, an interactive terminal shows a menu; otherwise the default `api` starter is used.'],
  ['`--list-templates`', 'Print the starters and exit.'],
  ['`--start <id>`', 'Create the full product starter instead of a template. The only value is `agentic`.'],
  ['`--module <id>`', 'Add a module to the Agentic Start. Repeatable. Needs `--start agentic`.'],
  ['`--example <name>`', 'Create the Agentic Start with an example: `product` or `research`. Implies `--start agentic`.'],
  ['`--context <kube-context>`', 'Kubernetes context for the Agentic Start, saved in `package.json`. Implies `--start agentic`.'],
  ['`--no-install`', 'Do not install dependencies of the Agentic Start.'],
];

function loadCli() {
  if (!existsSync(cliModule)) {
    throw new Error('packages/cli/dist is not built. Build the CLI (bun run build:packages at the repository root) and rerun.');
  }
  const result = spawnSync(process.execPath, [join(site, 'scripts/reference/cli-program.mjs'), cliModule, explainExample], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });
  if (result.status !== 0) throw new Error(`Could not load the archimancy CLI:\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function flatten(command) {
  return [command, ...command.commands.flatMap(flatten)];
}

function createTemplates() {
  const bun = process.versions.bun ? process.execPath : 'bun';
  const result = spawnSync(bun, [join(root, 'packages/create-archimancy/src/bin.ts'), '--list-templates'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`create-archimancy --list-templates failed:\n${result.stderr}`);
  return result.stdout.trimEnd();
}

function defaultText(value) {
  if (value === undefined || value === false) return '';
  if (Array.isArray(value)) return value.length ? JSON.stringify(value) : '';
  return JSON.stringify(value);
}

function checkExample(command, example) {
  const options = new Set(command.options.map(option => option.long).filter(Boolean));
  options.add('--help');
  for (const token of example.split(/\s+/u)) {
    const flag = token.split('=')[0];
    if (flag.startsWith('--') && !options.has(flag)) {
      throw new Error(`The example for archimancy ${command.path.join(' ')} uses ${flag}, which the command does not have.`);
    }
  }
  for (const option of command.options.filter(entry => entry.mandatory)) {
    if (!example.includes(option.long)) {
      throw new Error(`The example for archimancy ${command.path.join(' ')} omits the required option ${option.long}.`);
    }
  }
}

export function renderCli() {
  const contract = readJson('docs/v0.9-public-contract.json');
  const cli = loadCli();
  const commands = flatten(cli.tree)
    .filter(command => command.path.length > 0 && command.commands.length === 0)
    .sort((left, right) => left.path.join(' ').localeCompare(right.path.join(' ')));

  const contractCommands = new Map(contract.cli.commands.map(entry => [entry.name.split(' ')[0], entry]));
  const keys = commands.map(command => command.path.join(' '));
  const missingExamples = keys.filter(key => !examples[key]);
  const staleExamples = Object.keys(examples).filter(key => !keys.includes(key));
  if (missingExamples.length || staleExamples.length) {
    throw new Error(`CLI examples are out of date. Add: ${missingExamples.join(', ') || 'none'}. Remove: ${staleExamples.join(', ') || 'none'}.`);
  }

  // create-archimancy has no --help; keep the hand-written option list honest against its parser.
  const createSource = readText('packages/create-archimancy/src/cli-args.ts');
  for (const flag of ['--template', "'-t'", '--list-templates', '--start', '--module', '--example', '--context', '--no-install']) {
    if (!createSource.includes(flag)) throw new Error(`create-archimancy no longer parses ${flag}; update the CLI reference.`);
  }

  const lines = [
    frontmatter('CLI', 'Use this page to look up an archimancy or create-archimancy command, its options, defaults and exit codes.'),
    'This page lists every command of the `archimancy` CLI (package `@archimancy/cli`) and of `create-archimancy`, with',
    'their arguments, options, defaults and exit codes. Every command is a stable 1.0 candidate in the',
    `[public contract](${docsBase}/reference/public-contracts/).`,
    '',
    generatedNote('the built `archimancy` CLI and `docs/v0.9-public-contract.json`'),
    '',
    '## Synopsis',
    '',
    '```text title="archimancy --help"',
    cli.help.trimEnd(),
    '```',
    '',
    'Run `archimancy <command> --help` for the same text as each section below. Commands that compile or deploy',
    '(`build`, `dev`, `plan`, `deploy`, `status`, `destroy`, `delete`) run under Node; started from Bun, the CLI',
    'hands them to Node itself.',
    '',
    '## Exit codes',
    '',
    table(['Code', 'Meaning'], exitCodes),
    '',
    '## Commands',
    '',
    table(['Command', 'What it does'], commands.map(command => [
      `[${code(`archimancy ${command.path.join(' ')}`)}](#${anchor(`archimancy ${command.path.join(' ')}`)})`,
      text(command.description),
    ])),
    '',
  ];

  for (const command of commands) {
    const key = command.path.join(' ');
    const entry = contractCommands.get(command.path.at(-1));
    if (!entry) throw new Error(`archimancy ${key} is not in the public contract's cli.commands.`);
    checkExample(command, examples[key]);
    lines.push(`## archimancy ${key}`, '');
    lines.push(text(command.description), '');
    lines.push('```text title="Synopsis"', `archimancy ${key} ${command.usage}`.trimEnd(), '```', '');
    if (command.arguments.length) {
      lines.push(table(['Argument', 'Required', 'Description'], command.arguments.map(argument => [
        code(argument.variadic ? `${argument.name}...` : argument.name),
        argument.required ? 'yes' : 'no',
        text(argument.description),
      ])), '');
    }
    const options = command.options.filter(option => option.long !== '--help');
    if (options.length) {
      lines.push(table(['Option', 'Default', 'Description'], options.map(option => [
        code(option.flags) + (option.mandatory ? ' (required)' : ''),
        defaultText(option.defaultValue) ? code(defaultText(option.defaultValue)) : '',
        text(option.description),
      ])), '');
    }
    if (entry.contract.maturity !== 'stable-1.0-candidate') {
      lines.push(`Maturity: ${maturity(entry.contract.maturity)}.`, '');
    }
    lines.push('```sh title="Example"', examples[key], '```', '');
    if (key === 'explain') {
      const explained = cli.explain[explainExample];
      if (explained.status !== 0) throw new Error(`archimancy explain ${explainExample} exited ${explained.status}.`);
      lines.push('```text title="Output"', explained.output, '```', '');
    }
  }

  lines.push(
    '## create-archimancy',
    '',
    'Creates a new application from a starter. Run it as `bun create archimancy`.',
    '',
    '```text title="Synopsis"',
    'bun create archimancy <project-name> [--template <id>] [--list-templates]',
    'bun create archimancy <project-name> --start agentic [--module <id>]... [--example product|research] [--context <kube-context>] [--no-install]',
    '```',
    '',
    table(['Argument or option', 'Description'], createOptions),
    '',
    'It exits 0 on success and 1 with a message for an unknown option, a missing value, an unknown starter,',
    'or `--template` combined with `--start`. It has no `--help` option.',
    '',
    '```sh title="Example"',
    'bun create archimancy support-inbox --template api',
    '```',
    '',
    '```text title="bun create archimancy --list-templates"',
    createTemplates(),
    '```',
    '',
  );
  return lines.join('\n');
}

function anchor(heading) {
  return heading.toLowerCase().replace(/[^a-z0-9 -]/gu, '').replace(/ /gu, '-');
}
