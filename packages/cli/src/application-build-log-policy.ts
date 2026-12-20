/**
 * TypeKro's log level for a build. A Local development build also emits the
 * TypeKro composition, but Local never applies it, so TypeKro's emission
 * warnings (for example status fields KRO would leave unset, or a namespaced
 * resource without a namespace) say nothing about the running application;
 * they are kept to errors unless `archimancy dev --verbose` asks for every
 * detail. Other builds keep TypeKro's default, and an explicit
 * TYPEKRO_LOG_LEVEL always wins.
 */
export function applicationBuildTypeKroLogLevel(
  options: { readonly localDevelopment?: boolean; readonly verbose?: boolean },
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  if (environment.TYPEKRO_LOG_LEVEL !== undefined) return environment.TYPEKRO_LOG_LEVEL;
  return options.localDevelopment && !options.verbose ? 'error' : undefined;
}

/**
 * The CLI process's own TypeKro level. `archimancy dev` compiles the Local
 * application in this process as well as in its build child, and TypeKro
 * reads its level once, when it is first imported, so the CLI applies the
 * Local development policy before it loads any command.
 */
export function cliProcessTypeKroLogLevel(
  args: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  return applicationBuildTypeKroLogLevel({ localDevelopment: args[0] === 'dev', verbose: args.includes('--verbose') }, environment);
}
