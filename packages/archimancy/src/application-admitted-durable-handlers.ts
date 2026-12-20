/** The admitted serialization of one durable task or workflow handler. */
export interface ApplicationAdmittedDurableHandler {
  readonly source: string;
  readonly dependencies?: { readonly source: string; readonly resolveDir: string };
  readonly location?: { readonly file: string; readonly line: number; readonly column: number };
}

/**
 * @internal A generated runtime bundle replaces this exact framework-owned module
 * with the admitted graph's durable handlers, keyed by handler node identity. A
 * registration replayed inside that runtime then takes its compiled handler by
 * reference instead of re-deriving source from the (possibly minified) function.
 * Discovery and every other context take the original serialization.
 */
export function lookupAdmittedApplicationDurableHandler(_handlerNodeId: string): ApplicationAdmittedDurableHandler | undefined {
  return undefined;
}
