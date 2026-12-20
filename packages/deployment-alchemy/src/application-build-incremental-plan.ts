/** @internal Compiler-private planning DATA, not permission to load or reuse an
 * artifact. The owning build resource must rediscover these inputs and verify
 * output descriptors on EVERY invocation, including independent cold processes.
 * Fingerprints are supplied by the owning private build context; this module
 * never hashes configuration/credentials into public Alchemy state. */
export interface ApplicationBuildInput {
  readonly id: string;
  readonly fingerprint: string;
  readonly dependencies: readonly string[];
}
export interface ApplicationBuildTarget {
  readonly id: string;
  readonly inputs: readonly string[];
  readonly fingerprint: string;
}
export interface ApplicationBuildSnapshot {
  readonly globalFingerprint: string;
  /** False for opaque/dynamic or incompletely observed dependencies. */
  readonly closed: boolean;
  readonly inputs: readonly ApplicationBuildInput[];
  readonly targets: readonly ApplicationBuildTarget[];
}
export interface ApplicationIncrementalBuildPlan {
  readonly mode: 'cold' | 'incremental' | 'unchanged';
  readonly compileTargets: readonly string[];
  readonly reuseTargets: readonly string[];
  readonly retiredTargets: readonly string[];
}
const fail = () => new Error('APPLICATION_BUILD_DEPENDENCY_PLAN_INVALID');
const maximumMembers = 16384;
function names(values: readonly string[]): Set<string> {
  if (values.length > maximumMembers) throw fail();
  const set = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string' || !value || value.length > 4096 || /[\0\r\n]/u.test(value) || set.has(value)) throw fail();
    set.add(value);
  }
  return set;
}
function members<T extends { readonly id: string }>(values: readonly T[]): Map<string, T> {
  names(values.map(value => value.id));
  return new Map(values.map(value => [value.id, value]));
}
function validate(snapshot: ApplicationBuildSnapshot) {
  if (typeof snapshot.globalFingerprint !== 'string' || !snapshot.globalFingerprint || snapshot.globalFingerprint.length > 4096
    || typeof snapshot.closed !== 'boolean') throw fail();
  const inputs = members(snapshot.inputs), targets = members(snapshot.targets);
  let edges = 0;
  for (const input of inputs.values()) {
    if (typeof input.fingerprint !== 'string' || !input.fingerprint || input.fingerprint.length > 4096) throw fail();
    for (const dependency of names(input.dependencies)) {
      if ((!inputs.has(dependency) && snapshot.closed) || ++edges > 262144) throw fail();
    }
  }
  for (const target of targets.values()) {
    if (typeof target.fingerprint !== 'string' || !target.fingerprint || target.fingerprint.length > 4096) throw fail();
    for (const input of names(target.inputs)) {
      if ((!inputs.has(input) && snapshot.closed) || ++edges > 262144) throw fail();
    }
  }
  return { inputs, targets };
}
function sameNames(a: readonly string[], b: readonly string[]): boolean {
  const selected = new Set(b);
  return a.length === b.length && a.every(value => selected.has(value));
}
/** Reverse both old and new edges: removing an import or an input must invalidate
 * the old consumers too. Cyclic module graphs are permitted and terminate. */
export function planApplicationIncrementalBuild(current: ApplicationBuildSnapshot,
  previous: ApplicationBuildSnapshot | undefined, verifiedOutputs: readonly string[]): ApplicationIncrementalBuildPlan {
  const fresh = validate(current), prior = previous ? validate(previous) : undefined;
  const verified = names(verifiedOutputs);
  for (const id of verified) if (!fresh.targets.has(id)) throw fail();
  const compile = new Set<string>(), reuse = new Set<string>();
  const retiredTargets = [...prior?.targets.keys() ?? []].filter(id => !fresh.targets.has(id)).sort();
  const cold = !previous || !previous.closed || !current.closed || previous.globalFingerprint !== current.globalFingerprint;
  if (cold) for (const id of fresh.targets.keys()) compile.add(id);
  else if (prior) {
    const changed = new Set<string>();
    for (const id of new Set([...fresh.inputs.keys(), ...prior.inputs.keys()])) {
      const a = fresh.inputs.get(id), b = prior.inputs.get(id);
      if (!a || !b || a.fingerprint !== b.fingerprint || !sameNames(a.dependencies, b.dependencies)) changed.add(id);
    }
    const reverse = new Map<string, Set<string>>();
    for (const graph of [fresh, prior]) for (const input of graph.inputs.values()) for (const dependency of input.dependencies) {
      let parents = reverse.get(dependency);
      if (!parents) { parents = new Set(); reverse.set(dependency, parents); }
      parents.add(input.id);
    }
    const pending = [...changed];
    for (let index = 0; index < pending.length; index++) for (const parent of reverse.get(pending[index] ?? '') ?? []) {
      if (!changed.has(parent)) { changed.add(parent); pending.push(parent); }
    }
    for (const target of fresh.targets.values()) {
      const before = prior.targets.get(target.id);
      if (!before || !verified.has(target.id) || target.fingerprint !== before.fingerprint
        || !sameNames(target.inputs, before.inputs) || target.inputs.some(id => changed.has(id))) compile.add(target.id);
      else reuse.add(target.id);
    }
  }
  return Object.freeze({ mode: cold ? 'cold' : compile.size || retiredTargets.length ? 'incremental' : 'unchanged',
    compileTargets: Object.freeze([...compile].sort()), reuseTargets: Object.freeze([...reuse].sort()),
    retiredTargets: Object.freeze(retiredTargets) });
}
