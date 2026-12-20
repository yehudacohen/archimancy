import { isApplicationCallSiteName } from '@archimancy/core';
import ts from 'typescript';

/**
 * The build's half of call-site identity (design 07, 3.7): a call's id is
 * derived from names at runtime (`applicationCallSiteId`), so two calls of
 * the same member from one handler would share it unless each names its site
 * with `{ site: 'name' }`. A feature that has keyed calls collects them
 * statically and refuses what these helpers report.
 */
export interface ApplicationStaticCall {
  /** The calling handler, unique within the build (for example its file and position). */
  readonly handler: string;
  /** What is called, as the runtime names it (a dependency key, or a provider and its qualifier). */
  readonly target: string;
  readonly member: string;
  /** The `{ site }` the call passes: a name, none, or an expression the build can't read. */
  readonly site: string | undefined | { readonly dynamic: true };
  readonly file: string;
  readonly line: number;
}

export interface ApplicationCallSiteProblem {
  readonly call: ApplicationStaticCall;
  readonly reason: 'site-required' | 'site-duplicate' | 'site-dynamic' | 'site-invalid';
  readonly message: string;
}

/** Reads `{ site: '<name>' }` from a call's options argument. */
export function applicationStaticCallSite(options: ts.Expression | undefined): ApplicationStaticCall['site'] {
  if (!options) return undefined;
  if (!ts.isObjectLiteralExpression(options)) return { dynamic: true };
  let site: ApplicationStaticCall['site'];
  for (const property of options.properties) {
    if (ts.isSpreadAssignment(property)) return { dynamic: true };
    const name = property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : undefined;
    if (name !== 'site') continue;
    site = ts.isPropertyAssignment(property) && ts.isStringLiteralLike(property.initializer) ? property.initializer.text : { dynamic: true };
  }
  return site;
}

function describe(call: ApplicationStaticCall): string {
  return `${call.target}.${call.member} (${call.file}:${call.line})`;
}

/**
 * Every call whose id wouldn't be unique and stable: a site that isn't a
 * literal name, an invalid name, and, where one handler calls one member more
 * than once, a call without a site or with a site another of them uses.
 */
export function applicationCallSiteProblems(calls: readonly ApplicationStaticCall[]): readonly ApplicationCallSiteProblem[] {
  const problems: ApplicationCallSiteProblem[] = [];
  const groups = new Map<string, ApplicationStaticCall[]>();
  for (const call of calls) {
    if (typeof call.site === 'object') {
      problems.push({ call, reason: 'site-dynamic', message: `${describe(call)} passes { site } that isn't a string literal; a call site is named, never computed.` });
      continue;
    }
    if (call.site !== undefined && !isApplicationCallSiteName(call.site)) {
      problems.push({ call, reason: 'site-invalid', message: `${describe(call)} names its site ${JSON.stringify(call.site)}; use lowercase letters, digits and dashes.` });
      continue;
    }
    const key = `${call.handler}\0${call.target}\0${call.member}`;
    groups.set(key, [...(groups.get(key) ?? []), call]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const seen = new Set<string>();
    for (const call of group) {
      if (call.site === undefined) {
        problems.push({ call, reason: 'site-required', message: `${describe(call)} is one of ${group.length} calls of ${call.target}.${call.member} in one handler; name each with { site: '<name>' }.` });
      } else if (typeof call.site === 'string' && seen.has(call.site)) {
        problems.push({ call, reason: 'site-duplicate', message: `${describe(call)} reuses site ${JSON.stringify(call.site)} of another call of ${call.target}.${call.member} in the same handler.` });
      } else if (typeof call.site === 'string') {
        seen.add(call.site);
      }
    }
  }
  return problems.sort((a, b) => a.call.file.localeCompare(b.call.file) || a.call.line - b.call.line);
}
