/** The authored build step names a package script and project-relative inputs. */
export interface LocalApplicationWebBuildDeclaration {
  readonly script: string;
  readonly inputs: readonly string[];
  /** Local assembly profiles that select this package script. */
  readonly profiles?: readonly string[];
  /** Explicit public configuration bindings visible to the package script. */
  readonly configuration?: readonly string[];
}
/** Host-to-publisher path for one private Local build. */
export const localWebBuildRootEnvironment = 'ARCHIMANCY_LOCAL_WEB_BUILD_ROOT';
export const localWebBuildProfileEnvironment = 'ARCHIMANCY_LOCAL_WEB_BUILD_PROFILE';

/** The build scope can include source files and directories. The builder
 * verifies the resolved paths and their contents in its own custody. */
export function snapshotLocalApplicationWebBuild(value: unknown): LocalApplicationWebBuildDeclaration {
  const invalid = () => new Error('ARCHIMANCY_BUILD_INPUT_INVALID');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(fields).some(key => key !== 'script' && key !== 'inputs' && key !== 'configuration' && key !== 'profiles')
    || !fields.script || !fields.inputs || Object.values(fields).some(field => !Object.hasOwn(field, 'value'))) throw invalid();
  const script: unknown = fields.script.value;
  const inputs: unknown = fields.inputs.value;
  if (typeof script !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/u.test(script)
    || !Array.isArray(inputs) || !inputs.length || inputs.length > 256 || Reflect.ownKeys(inputs).length !== inputs.length + 1) throw invalid();
  const paths = new Set<string>();
  for (let index = 0; index < inputs.length; index++) {
    const path: unknown = Object.getOwnPropertyDescriptor(inputs, String(index))?.value;
    if (typeof path !== 'string' || !path || path.length > 4096 || /[\\\0\r\n]/u.test(path)
      || path.split('/').some(segment => !segment || segment === '.' || segment === '..')
      || paths.has(path)) throw invalid();
    paths.add(path);
  }
  const configuration: unknown = fields.configuration?.value;
  const bindings = new Set<string>();
  if (configuration !== undefined) {
    if (!Array.isArray(configuration) || configuration.length > 128 || Reflect.ownKeys(configuration).length !== configuration.length + 1) throw invalid();
    for (let index = 0; index < configuration.length; index++) {
      const key: unknown = Object.getOwnPropertyDescriptor(configuration, String(index))?.value;
      if (typeof key !== 'string' || !/^[A-Z_][A-Z0-9_]{0,127}$/u.test(key)
        || /^(?:PATH$|HOME$|TMP(?:DIR)?$|TEMP$|NODE_|BUN_|LD_|DYLD_|ARCHIMANCY_LOCAL_WEB_BUILD_)/u.test(key)
        || /(?:^|_)(?:TOKEN|SECRET|PASSWORD|CREDENTIAL)(?:_|$)/u.test(key)
        || bindings.has(key)) throw invalid();
      bindings.add(key);
    }
  }
  const profiles: unknown = fields.profiles?.value;
  const selected = new Set<string>();
  if (profiles !== undefined) {
    if (!Array.isArray(profiles) || !profiles.length || profiles.length > 128 || Reflect.ownKeys(profiles).length !== profiles.length + 1) throw invalid();
    for (let index = 0; index < profiles.length; index++) {
      const profile: unknown = Object.getOwnPropertyDescriptor(profiles, String(index))?.value;
      if (typeof profile !== 'string' || !/^[a-z][a-z0-9-]{0,127}$/u.test(profile) || selected.has(profile)) throw invalid();
      selected.add(profile);
    }
  }
  return Object.freeze({ script, inputs: Object.freeze([...paths].sort()),
    ...(selected.size ? { profiles: Object.freeze([...selected].sort()) } : {}),
    ...(bindings.size ? { configuration: Object.freeze([...bindings].sort()) } : {}) });
}
