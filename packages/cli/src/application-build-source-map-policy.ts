/**
 * Assembly profiles select optional build policy. Local's retained output
 * omits the optional handler map; every other (or absent) profile preserves
 * the normal source-map artifact. Provider/runtime authority stays in the
 * selected concrete bindings, not an independent deployment target.
 */
export function applicationBuildSourceMapPolicy(profile: string | undefined): {
  readonly emit: boolean;
  readonly includeSourceContent: false;
  readonly redactPaths: false;
} {
  return {
    emit: profile !== 'local',
    includeSourceContent: false,
    redactPaths: false,
  };
}
