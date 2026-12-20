// Renders reference/provider-catalog.mdx from source.
//
// Brief: every provider constructor `@archimancy/archimancy` exports (Database.postgres, EventLog.rivet,
// WorkflowEngine.hatchet, IdentityProvider.*, ...), with the capability it implements, its maturity, whether it
// creates its infrastructure or connects to infrastructure you run, where it deploys, and which runtime bundles
// in `@archimancy/runtimes` select it. All of it is read from the TypeScript source:
// - capabilities and their guarantees from the provider tokens (`applicationQualifiableProviderToken` with a
//   `builtInProviderContract`, or `defineApplicationProvider` with `requirements`);
// - constructors from every `maintainedBuiltInImplementation(...)` and
//   `maintainedApplicationCapabilityImplementation(...)` call, with their `maturity`, `lifecycle` and
//   `deploymentFamily` (a constructor without `maturity` is `beta`, or `external` when its lifecycle is);
// - runtime selection from the constructor calls in packages/runtimes/src/local.ts and aws-eks.ts.
// Values that depend on the constructor's options are listed together ("creates or connects").
import ts from 'typescript';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { code, docsBase, frontmatter, generatedNote, link, maturity, readText, root, table, text } from './shared.mjs';

const providerSources = 'packages/archimancy/src';
const runtimeSources = [
  ['Local', 'packages/runtimes/src/local.ts', 'runtimes/local'],
  ['AWS EKS', 'packages/runtimes/src/aws-eks.ts', 'runtimes/aws-eks'],
];

const lifecycleText = {
  application: 'creates',
  retained: 'creates and keeps',
  shared: 'creates shared',
  external: 'connects',
};

// Which building-block page explains each capability.
const capabilityPages = {
  ActorRuntime: 'building-blocks/behavior/actors',
  AnalyticalDatabase: 'building-blocks/data/analytics-and-lakehouse',
  ApplicationHost: 'runtimes/overview',
  Cdn: 'building-blocks/data/object-storage-and-artifacts',
  ContainerRegistry: 'deploy/container-images',
  EventLog: 'building-blocks/behavior/events-streams-and-feeds',
  FiniteExecutionHost: 'building-blocks/behavior/jobs',
  HttpExposure: 'building-blocks/interfaces/http-routes-and-gateways',
  IdentityProvider: 'building-blocks/identity/identity-sessions-oauth',
  JobResultStore: 'building-blocks/behavior/jobs',
  JobRuntime: 'building-blocks/behavior/jobs',
  LakehouseDataset: 'building-blocks/data/analytics-and-lakehouse',
  LakehouseQuery: 'building-blocks/data/analytics-and-lakehouse',
  ManagedModelStore: 'building-blocks/lifecycle/managed-models-and-reconciliation',
  ObjectStorage: 'building-blocks/data/object-storage-and-artifacts',
  OperatorRuntime: 'building-blocks/lifecycle/operators-and-custom-resources',
  Scheduler: 'building-blocks/behavior/schedules',
  Search: 'building-blocks/data/search',
  TransactionalDatabase: 'building-blocks/data/models-and-migrations',
  WorkflowEngine: 'building-blocks/behavior/workflows',
  WorkflowGateway: 'building-blocks/behavior/workflows',
};

// Token methods that are not provider constructors: helpers that wrap another provider, endpoint values, the
// scheduling API and dataset operations.
const helpers = new Set([
  'ContainerRegistry.nodePort',
  'LakehouseDataset.append',
  'LakehouseDataset.deleteRows',
  'LakehouseDataset.purgePartitions',
  'LakehouseDataset.query',
  'LakehouseQuery.query',
  'ContainerRegistry.origin',
  'ObjectStorage.backup',
  'Scheduler.schedule',
]);

// Constructors that build their implementation through another constructor and share its declaration.
const aliases = {
  'IdentityProvider.deterministic': 'IdentityProvider.from',
};

function sourceFiles(directory) {
  return readdirSync(join(root, directory), { withFileTypes: true })
    .flatMap(entry => entry.isDirectory()
      ? sourceFiles(join(directory, entry.name))
      : /\.ts$/u.test(entry.name) && !/\.d\.ts$/u.test(entry.name) ? [join(directory, entry.name)] : [])
    .sort();
}

function parse(path) {
  return ts.createSourceFile(path, readText(path), ts.ScriptTarget.Latest, true);
}

function walk(node, visit) {
  visit(node);
  node.forEachChild(child => walk(child, visit));
}

function unwrap(expression) {
  let current = expression;
  while (current && (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression?.(current))) {
    current = current.expression;
  }
  return current;
}

/** Possible string values of an expression: literals, and both branches of conditionals. */
function values(expression) {
  const node = unwrap(expression);
  if (!node) return [];
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isConditionalExpression(node)) return [...values(node.whenTrue), ...values(node.whenFalse)];
  return ['?'];
}

/** Properties of an object literal, merging both branches of conditional spreads. */
function properties(expression, result = new Map()) {
  const node = unwrap(expression);
  if (!node) return result;
  if (ts.isConditionalExpression(node)) {
    properties(node.whenTrue, result);
    properties(node.whenFalse, result);
    return result;
  }
  if (!ts.isObjectLiteralExpression(node)) return result;
  for (const property of node.properties) {
    if (ts.isSpreadAssignment(property)) {
      properties(property.expression, result);
    } else if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
      const name = property.name.text;
      const initializer = unwrap(property.initializer);
      const current = result.get(name) ?? [];
      result.set(name, [...current, ...(ts.isObjectLiteralExpression(initializer) ? [initializer] : values(initializer))]);
    }
  }
  return result;
}

function stringArray(expression) {
  const node = unwrap(expression);
  return node && ts.isArrayLiteralExpression(node)
    ? node.elements.filter(ts.isStringLiteralLike).map(element => element.text)
    : [];
}

function readTokens() {
  const tokens = new Map();
  for (const path of sourceFiles(providerSources)) {
    walk(parse(path), node => {
      if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) return;
      const call = unwrap(node.initializer);
      if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return;
      const factory = call.expression.text;
      if (factory !== 'applicationQualifiableProviderToken' && factory !== 'defineApplicationProvider') return;
      const literal = unwrap(call.arguments[0]);
      if (!literal || !ts.isObjectLiteralExpression(literal)) return;
      const token = { variable: node.name.text, name: undefined, description: undefined, requirements: [], guarantees: [], methods: [] };
      for (const property of literal.properties) {
        if (ts.isMethodDeclaration(property) && ts.isIdentifier(property.name) && property.name.text !== 'accepts') token.methods.push(property.name.text);
        if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) continue;
        const initializer = unwrap(property.initializer);
        if ((property.name.text === 'name' || property.name.text === 'interface') && ts.isStringLiteralLike(initializer)) token.name = initializer.text;
        if (property.name.text === 'description' && ts.isStringLiteralLike(initializer)) token.description = initializer.text;
        if (property.name.text === 'requirements') token.requirements = stringArray(initializer);
        if (property.name.text === 'contract' && ts.isCallExpression(initializer)
          && ts.isIdentifier(initializer.expression) && initializer.expression.text === 'builtInProviderContract') {
          token.guarantees = stringArray(initializer.arguments[1]);
        }
        if (property.name.text === 'contract' && ts.isObjectLiteralExpression(initializer)) {
          for (const member of initializer.properties) {
            if (!ts.isPropertyAssignment(member) || !ts.isIdentifier(member.name)) continue;
            if (member.name.text === 'requirements') token.requirements = stringArray(member.initializer);
            if (member.name.text === 'guarantees') token.guarantees = stringArray(member.initializer);
          }
        }
      }
      if (token.name) tokens.set(node.name.text, token);
    });
  }
  return tokens;
}

function readConstructors(tokens) {
  const constructors = new Map();
  const add = (tokenVariable, exports, props) => {
    const token = tokens.get(tokenVariable);
    // The helpers forward a `token` parameter; only calls with a literal constructor name are constructors.
    if (!token && exports.every(name => name === '?')) return;
    if (!token) throw new Error(`Provider token ${tokenVariable} was not found in ${providerSources}.`);
    const lifecycles = (props.get('lifecycle') ?? []).filter(value => typeof value === 'string');
    const declared = (props.get('maturity') ?? []).filter(value => typeof value === 'string');
    const maturities = declared.length ? declared : lifecycles.map(lifecycle => lifecycle === 'external' ? 'external' : 'beta');
    const families = (props.get('deploymentFamily') ?? []).filter(value => typeof value === 'string');
    for (const name of exports) {
      if (name === '?') throw new Error(`A ${token.name} constructor has an export name that is not a string literal.`);
      const entry = constructors.get(name) ?? { name, capability: token.name, lifecycles: new Set(), maturities: new Set(), families: new Set() };
      if (entry.capability !== token.name) throw new Error(`${name} implements both ${entry.capability} and ${token.name}.`);
      for (const value of lifecycles) entry.lifecycles.add(value);
      for (const value of maturities) entry.maturities.add(value);
      for (const value of families) entry.families.add(value);
      constructors.set(name, entry);
    }
  };
  // A helper function that forwards one of its parameters as the constructor name, such as
  // `function wrapper(constructorExport, provider) { return maintainedBuiltInImplementation(Token, constructorExport, provider, {...}); }`.
  // Its callers pass the literal name; each such call is a constructor of the helper's token, with the helper's properties.
  const wrappers = new Map();
  const parsed = sourceFiles(providerSources).map(parse);
  for (const file of parsed) {
    walk(file, node => {
      if (!ts.isFunctionDeclaration(node) || !node.name || !node.body) return;
      const parameterNames = node.parameters.map(parameter => (ts.isIdentifier(parameter.name) ? parameter.name.text : undefined));
      walk(node.body, inner => {
        if (!ts.isCallExpression(inner) || !ts.isIdentifier(inner.expression) || inner.expression.text !== 'maintainedBuiltInImplementation') return;
        const tokenArgument = unwrap(inner.arguments[0]);
        const nameArgument = unwrap(inner.arguments[1]);
        if (!tokenArgument || !ts.isIdentifier(tokenArgument) || !nameArgument || !ts.isIdentifier(nameArgument)) return;
        const index = parameterNames.indexOf(nameArgument.text);
        if (index >= 0) wrappers.set(node.name.text, { token: tokenArgument.text, index, props: inner.arguments[3] });
      });
    });
  }
  for (const file of parsed) {
    walk(file, node => {
      if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return;
      const callee = node.expression.text;
      const wrapper = wrappers.get(callee);
      if (wrapper) {
        // The helper's own literal properties, plus those its caller passes in object literals (for example an
        // `options` argument the helper reads `options.maturity` from); a forwarded, non-literal value is dropped.
        const merged = new Map();
        const merge = source => {
          for (const [key, found] of source) {
            const kept = found.filter(value => value !== '?');
            if (kept.length) merged.set(key, [...(merged.get(key) ?? []), ...kept]);
          }
        };
        merge(properties(wrapper.props));
        for (const argument of node.arguments) {
          const unwrapped = unwrap(argument);
          if (unwrapped && ts.isObjectLiteralExpression(unwrapped)) merge(properties(unwrapped));
        }
        add(wrapper.token, values(node.arguments[wrapper.index]), merged);
        return;
      }
      const tokenArgument = unwrap(node.arguments[0]);
      if (!tokenArgument || !ts.isIdentifier(tokenArgument)) return;
      if (callee === 'maintainedBuiltInImplementation') {
        const nameArgument = unwrap(node.arguments[1]);
        // The helper's own call forwards a parameter; its callers are read above.
        if (nameArgument && ts.isIdentifier(nameArgument)) return;
        add(tokenArgument.text, values(node.arguments[1]), properties(node.arguments[3]));
      } else if (callee === 'maintainedApplicationCapabilityImplementation' || callee === 'defineApplicationCapabilityImplementation') {
        const props = properties(node.arguments[1]);
        const provider = (props.get('provider') ?? []).find(value => typeof value !== 'string');
        if (!provider) return;
        add(tokenArgument.text, properties(provider).get('export') ?? [], props);
      }
    });
  }
  // Token methods that return a provider value rather than an implementation. The profile turns the value into an
  // implementation, so the constructor itself declares no maturity or lifecycle.
  for (const token of tokens.values()) {
    for (const method of token.methods) {
      const name = `${token.variable}.${method}`;
      if (helpers.has(name) || constructors.has(name)) continue;
      const alias = aliases[name];
      if (alias) {
        const target = constructors.get(alias);
        if (!target) throw new Error(`${name} is documented as lowering through ${alias}, which is not a constructor.`);
        constructors.set(name, { ...target, name, alias });
        continue;
      }
      constructors.set(name, { name, capability: token.name, lifecycles: new Set(), maturities: new Set(), families: new Set(), undeclared: true });
    }
  }
  for (const name of [...helpers, ...Object.keys(aliases)]) {
    const [variable, method] = name.split('.');
    if (![...tokens.values()].some(token => token.variable === variable && token.methods.includes(method))) {
      throw new Error(`${name} is listed in providers.mjs but is no longer a provider token method.`);
    }
  }
  return constructors;
}

function readRuntimeSelections(constructors) {
  const selections = new Map();
  for (const [label, path] of runtimeSources) {
    walk(parse(path), node => {
      if (!ts.isCallExpression(node)) return;
      const callee = node.expression.getText();
      if (!constructors.has(callee)) return;
      if (!selections.has(callee)) selections.set(callee, new Set());
      selections.get(callee).add(label);
    });
  }
  return selections;
}

const maturityOrder = ['stable', 'beta', 'preview', 'experimental', 'external'];
const ordered = (set, order) => [...set].sort((left, right) => order.indexOf(left) - order.indexOf(right) || left.localeCompare(right));

export function renderProviderCatalog() {
  const tokens = readTokens();
  const constructors = readConstructors(tokens);
  const selections = readRuntimeSelections(constructors);
  const capabilities = [...new Set([...constructors.values()].map(entry => entry.capability))].sort();
  const tokenByName = new Map([...tokens.values()].map(token => [token.name, token]));
  const count = constructors.size;
  const selectedCount = selections.size;

  const lines = [
    frontmatter('Compare provider guarantees', 'Use this page to compare provider constructors: capability, maturity, what each creates or connects to, and which runtimes select it.'),
    `A *provider* is the implementation a profile selects for a *capability*. This catalog lists all ${count} provider`,
    'constructors that `@archimancy/archimancy` exports, grouped by capability, with the guarantees every provider of',
    'that capability must keep. Use it to choose a provider for a profile, or to see what a runtime selects for you.',
    '',
    generatedNote('the provider constructors of `@archimancy/archimancy` and the runtimes of `@archimancy/runtimes`'),
    '',
    '## How to read the catalog',
    '',
    table(['Column', 'Meaning'], [
      ['Maturity', `The constructor's own maturity, from its source. \`external\` means the provider connects to infrastructure you run, so its guarantees are those of your service. An implementation without a declared maturity is \`beta\`. \`not declared\` means the constructor returns a provider value that the profile turns into an implementation, and the value carries no maturity or lifecycle of its own. See [maturity labels](${docsBase}/reference/public-contracts/#maturity-labels).`],
      ['Infrastructure', '`creates`: Archimancy creates the service and deletes it with the application. `creates and keeps`: Archimancy creates it and keeps it, with its data, when the application is destroyed. `creates shared`: one installation serves several applications. `connects`: Archimancy connects to a service you run and leaves its lifecycle to you. Two values joined by "or" mean the constructor\'s options choose, for example `provision: false`.'],
      ['Deploys to', 'The deployment family the constructor declares: `kubernetes` or `aws`. Empty when the constructor does not fix one.'],
      ['Selected by', `Which runtime bundle in \`@archimancy/runtimes\` selects it: ${runtimeSources.map(([label, , slug]) => link(label, slug)).join(' or ')}. Any profile can select any constructor with \`profile.provide(...)\`.`],
    ]),
    '',
    `${selectedCount} of the ${count} constructors are selected by a runtime bundle; the rest you select yourself in a`,
    `profile or a profile fragment. See [Profiles, providers and injection](${docsBase}/learn/concepts/profiles-providers-injection/).`,
    '',
    '## Capabilities',
    '',
    table(['Capability', 'What it provides', 'Every provider must support', 'Your program can rely on', 'Constructors'], capabilities.map(name => {
      const token = tokenByName.get(name);
      const members = [...constructors.values()].filter(entry => entry.capability === name);
      return [
        `[${code(name)}](#${name.toLowerCase()})`,
        text(token?.description ?? ''),
        terms(token?.requirements),
        terms(token?.guarantees),
        String(members.length),
      ];
    })),
    '',
  ];

  for (const name of capabilities) {
    const token = tokenByName.get(name);
    const members = [...constructors.values()].filter(entry => entry.capability === name).sort((left, right) => left.name.localeCompare(right.name));
    lines.push(`### ${name}`, '');
    const page = capabilityPages[name];
    lines.push(`${text(token?.description ?? '')}${page ? ` See ${link(pageTitleFor(page), page)}.` : ''}`.trim(), '');
    lines.push(table(['Constructor', 'Maturity', 'Infrastructure', 'Deploys to', 'Selected by'], members.map(entry => [
      code(`${entry.name}()`),
      entry.undeclared ? 'not declared' : ordered(entry.maturities, maturityOrder).map(maturity).join(' or '),
      ordered(entry.lifecycles, Object.keys(lifecycleText)).map(value => lifecycleText[value] ?? value).join(' or '),
      ordered(entry.families, []).join(', '),
      ordered(selections.get(entry.name) ?? new Set(), runtimeSources.map(([label]) => label)).join(', '),
    ])), '');
    const undeclared = members.filter(entry => entry.undeclared).map(entry => entry.name);
    if (undeclared.length) {
      lines.push(`{/* GAP: ${undeclared.join(', ')} ${undeclared.length === 1 ? 'returns' : 'return'} a provider value with no declared maturity or lifecycle, so this catalog cannot state either. */}`, '');
    }
  }

  lines.push(
    '## Selecting a provider',
    '',
    'Choose the provider whose guarantees your program needs, not the one that happens to share a protocol with',
    'your infrastructure: an S3-compatible endpoint is not the same as a provider that manages the bucket\'s',
    "lifecycle. A profile binds each named capability, such as `TransactionalDatabase.named('support')`, once; a",
    'second binding fails when the profile is defined.',
    '',
    'Workflow engines depend on the target. `WorkflowEngine.rivet()` runs on Local and on AWS EKS, where an',
    'environment that names no workflow engine gets the platform\'s Rivet engine. `WorkflowEngine.hatchet()` runs on',
    'both and is honoured on AWS EKS when named. The plain AWS target supports only Hatchet today; binding Rivet',
    'there is refused at plan time with `AWS_PROVIDER_INCOMPATIBLE`.',
    '',
    'This catalog reports each constructor\'s declared maturity and does not upgrade maturity: a provider is only',
    'as mature as its own entry says, whatever runtime selects it.',
    '',
  );
  return lines.join('\n');
}

function terms(values = []) {
  const prose = values.some(value => /\s/u.test(value));
  return values.map(value => prose ? text(value) : code(value)).join(prose ? '; ' : ', ');
}

function pageTitleFor(slug) {
  const source = readText(`docs-site/src/content/docs/${slug}.mdx`);
  const match = /^title:\s*"?(.+?)"?\s*$/mu.exec(source);
  if (!match) throw new Error(`No title in docs-site/src/content/docs/${slug}.mdx.`);
  return match[1];
}
