import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

interface Contract {
  readonly maturity?: string;
  readonly stability?: string;
  readonly inherits?: string;
}
interface Entrypoint {
  readonly name: string;
  readonly contract: Contract;
  readonly symbols: readonly string[];
  readonly symbolContracts?: readonly { readonly name: string; readonly contract: Contract }[];
}
interface PackageContract {
  readonly name: string;
  readonly contract: Contract;
  readonly entrypoints: readonly Entrypoint[];
}
const root = new URL('../../../', import.meta.url);
const inventory: { readonly packages: readonly PackageContract[] } = JSON.parse(
  await readFile(new URL('docs/v0.9-public-contract.json', root), 'utf8'),
);

function location(packageName: string, entrypointName: string) {
  const pkg = inventory.packages.find(candidate => candidate.name === packageName);
  const entrypoint = pkg?.entrypoints.find(candidate => candidate.name === entrypointName);
  if (!pkg || !entrypoint) throw new Error(`Missing public contract ${packageName}:${entrypointName}.`);
  return { pkg, entrypoint };
}
function symbolContract(packageName: string, entrypointName: string, symbol: string): Contract {
  const { pkg, entrypoint } = location(packageName, entrypointName);
  if (!entrypoint.symbols.includes(symbol)) throw new Error(`Missing exported symbol ${symbol}.`);
  return entrypoint.symbolContracts?.find(candidate => candidate.name === symbol)?.contract
    ?? (entrypoint.contract.maturity ? entrypoint.contract : pkg.contract);
}

describe('supported local execution contract maturity', () => {
  it('classifies the entire local-postgres boundary and all its symbols preview/experimental', () => {
    const { entrypoint } = location('@archimancy/deployment-alchemy', './local-postgres');
    expect(entrypoint.contract).toMatchObject({ maturity: 'preview', stability: 'experimental' });
    expect(entrypoint.symbols).toContain('withApplicationLocalPostgresAlchemyApplication');
    expect(entrypoint.symbols).toContain('ApplicationLocalAlchemyApplicationRuntime');
    for (const symbol of entrypoint.symbols) {
      expect(symbolContract('@archimancy/deployment-alchemy', './local-postgres', symbol)).toMatchObject({ maturity: 'preview', stability: 'experimental' });
    }
  });

  it('narrows compiler-root local bridges rather than inheriting stable package defaults', () => {
    for (const symbol of ['compileApiLocalApplicationRuntime', 'localApplicationMigrationSourceIdentity', 'localApplicationRuntimeSourceIdentity']) {
      expect(symbolContract('@archimancy/compiler', '.', symbol)).toMatchObject({ maturity: 'preview', stability: 'experimental' });
    }
  });

  it('classifies the complete compiler local-framework-schema entrypoint preview/experimental', () => {
    const { entrypoint } = location('@archimancy/compiler', './local-framework-schema');
    expect(entrypoint.contract).toMatchObject({ maturity: 'preview', stability: 'experimental' });
    expect(symbolContract('@archimancy/compiler', './local-framework-schema', 'localApplicationFrameworkPostgresSchema')).toMatchObject({ maturity: 'preview', stability: 'experimental' });
  });

  it('keeps workflow candidate bridges on the focused experimental subpath and absent from the package root', () => {
    const { entrypoint } = location('@archimancy/compiler', '.');
    for (const symbol of ['compileApiLocalWorkflowQualificationCandidate','reproveApiLocalWorkflowQualificationCandidate']) {
      expect(entrypoint.symbols).not.toContain(symbol);
      expect(symbolContract('@archimancy/compiler', './local-workflow-qualification', symbol)).toMatchObject({ maturity: 'preview', stability: 'experimental' });
    }
    for (const name of ['captureLocalRuntimeNativeBaseline', 'prepareLocalDevWorkflowNativeCompilation', 'inspectLocalDevWorkflowNativeCompilation', 'compileLocalDevWorkflowNativeCandidate']) expect(entrypoint.symbols).not.toContain(name);
  });

  it('exposes exactly the focused bridge pair at runtime and refuses unissued roots', async () => {
    // static-import-exception: loaded after this test's mocks and module state are in place.
    const rootExports = await import('@archimancy/compiler');
    // static-import-exception: loaded after this test's mocks and module state are in place.
    const focused = await import('@archimancy/compiler/local-workflow-qualification');
    expect(Object.keys(focused).sort()).toEqual(['compileApiLocalWorkflowQualificationCandidate','reproveApiLocalWorkflowQualificationCandidate']);
    for (const name of Object.keys(focused)) expect(rootExports).not.toHaveProperty(name);
    const signal = new AbortController().signal;
    await expect(focused.compileApiLocalWorkflowQualificationCandidate({},'workflow:neutral',signal)).rejects.toThrow('check=origin');
    await expect(focused.reproveApiLocalWorkflowQualificationCandidate({},{},signal)).rejects.toThrow('check=origin');
  // The first import of the whole compiler package exceeds 5 s on a loaded host.
  }, 60_000);

  it('keeps the Local issuer handoffs within the first-party preview subpath', async () => {
    const { entrypoint } = location('@archimancy/compiler', '.');
    // static-import-exception: loaded after this test's mocks and module state are in place.
    const focused = await import('@archimancy/compiler/local-query-qualification');
    const names = [
      'closeApiLocalQueryQualificationCandidate',
      'commitApiLocalQueryQualificationCandidate',
      'createApiLocalQueryCompilerLifetime',
      'localDevWarmRequestProof',
      'prepareApiLocalQueryQualificationCandidate',
      'reproveApiLocalQueryQualificationCandidate',
      'withApiLocalRuntimePreparedDiscovery',
      'withLocalDevWarmRequest',
    ];
    expect(Object.keys(focused).sort()).toEqual(names);
    for (const symbol of names) {
      expect(entrypoint.symbols).not.toContain(symbol);
      expect(symbolContract('@archimancy/compiler','./local-query-qualification',symbol)).toMatchObject({ maturity:'preview',stability:'experimental' });
    }
  });

  it('does not demote unrelated compiler APIs', () => {
    expect(symbolContract('@archimancy/compiler', '.', 'compileTypeKroComposition')).toMatchObject({ maturity: 'stable-1.0-candidate', stability: 'stable' });
  });

  it('documents exposed bridge declarations experimental, not internal', async () => {
    const declarations: readonly (readonly [string, readonly string[]])[] = [
      ['packages/compiler/src/pipeline/local-application-runtime.ts', ['compileApiLocalApplicationRuntime', 'localApplicationMigrationSourceIdentity', 'localApplicationRuntimeSourceIdentity', 'withApiLocalRuntimePreparedDiscovery']],
      ['packages/compiler/src/local-framework-schema.ts', ['localApplicationFrameworkPostgresSchema']],
      ['packages/deployment-alchemy/src/local-postgres-fenced-execution.ts', ['ApplicationLocalAlchemyApplicationRuntime', 'ApplicationLocalPostgresSelectedContribution', 'withApplicationLocalPostgresAlchemyApplication', 'executeApplicationLocalPostgresWithAlchemy']],
      ['packages/deployment-alchemy/src/local-postgres-execution.ts', ['executeApplicationLocalPostgres']],
      ['packages/deployment-alchemy/src/local-postgres-resources.ts', ['ApplicationLocalPostgresResourceInput', 'applicationLocalPostgresResourcePlan']],
    ];
    for (const [path, names] of declarations) {
      const source = ts.createSourceFile(path, await readFile(new URL(path, root), 'utf8'), ts.ScriptTarget.Latest, true);
      for (const name of names) {
        const declaration = source.statements.find(node =>
          (ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node)) && node.name?.text === name,
        );
        if (!declaration) throw new Error(`Missing source declaration ${name}.`);
        const tags = ts.getJSDocTags(declaration).map(tag => tag.tagName.text);
        expect(tags, `${path}:${name}`).toContain('experimental');
        expect(tags, `${path}:${name}`).not.toContain('internal');
      }
    }
  });

  it('keeps private implementation functions outside the supported export maps', () => {
    expect(location('@archimancy/deployment-alchemy', './local-postgres').entrypoint.symbols).not.toContain('executeApplicationLocalPostgresWithinScope');
    expect(location('@archimancy/deployment-alchemy', './local-postgres').entrypoint.symbols).not.toContain('applicationLocalPostgresResourceProps');
  });
});
