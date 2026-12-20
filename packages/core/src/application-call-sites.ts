/**
 * Call-site identity (design 07, 3.7): a call site's id is made of names,
 * never a source position, so a redeploy or a reordered handler keeps every
 * key. `<declaration>.<target>.<member>[:<site>]`, where the declaration is
 * the framework's stable id for the calling handler, the target names what is
 * called (a dependency key, or a provider and its qualifier), and `site` names
 * one of several calls of the same member from one handler.
 */
export interface ApplicationCallSite {
  readonly declaration: string;
  readonly target: string;
  readonly member: string;
  readonly site?: string;
}

const segment = /^[A-Za-z0-9][A-Za-z0-9_.:@-]*$/u;
const siteName = /^[a-z][a-z0-9-]*$/u;

export class ApplicationCallSiteError extends Error {
  readonly code = 'APPLICATION_CALL_SITE_INVALID';
}

/** True for a valid `{ site }` name: lowercase letters, digits and dashes, starting with a letter. */
export function isApplicationCallSiteName(site: string): boolean {
  return siteName.test(site);
}

export function applicationCallSiteId(callSite: ApplicationCallSite): string {
  for (const [part, value] of [['declaration', callSite.declaration], ['target', callSite.target], ['member', callSite.member]] as const) {
    if (!segment.test(value)) throw new ApplicationCallSiteError(`A call site's ${part} must be a stable name, not ${JSON.stringify(value)}.`);
  }
  if (callSite.site !== undefined && !isApplicationCallSiteName(callSite.site)) {
    throw new ApplicationCallSiteError(`A call site's name must be lowercase letters, digits and dashes, not ${JSON.stringify(callSite.site)}.`);
  }
  return `${callSite.declaration}.${callSite.target}.${callSite.member}${callSite.site ? `:${callSite.site}` : ''}`;
}

/**
 * One call's key: the execution that made it (a command id, `processor:<event id>`,
 * a run or occurrence id), the call site, and a caller key where the site can
 * run more than once per execution.
 */
export function applicationCallSiteKey(parts: { readonly execution: string; readonly callSite: string; readonly key?: string }): string {
  if (!parts.execution.trim()) throw new ApplicationCallSiteError('A call key needs the execution that made the call.');
  return `${parts.execution}/${parts.callSite}${parts.key ? `/${parts.key}` : ''}`;
}
