/**
 * @internal Whether this module graph runs as a compiled runtime bundle.
 *
 * The compiler replaces this exact framework-owned module with `true` in every
 * runtime bundle it emits; discovery and source-run processes keep `false`. A
 * compiled runtime executes the callbacks the compiler admitted through their
 * generated factories. Registrations that its bundled application modules
 * repeat while they evaluate are inert, so callback serialization there never
 * resolves source dependencies and never reads authoring files: a packed worker
 * runs where the authoring tree does not exist.
 */
export const applicationCompiledRuntime: boolean = false;
