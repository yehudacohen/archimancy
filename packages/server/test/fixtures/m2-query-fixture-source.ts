// Pure source-template preparation for the future claimed native M2 fixture.
// Does not allocate ports, provision/adopt resources, load secrets or write files.
export interface M2QueryFixtureAllocation {
  readonly application: string; readonly namespace: string; readonly eventLogName: string;
  readonly hostName: string; readonly cursorPrefix: string;
  readonly hostPort: number; readonly alphaPort: number; readonly betaPort: number;
  readonly postgres: { readonly context: string; readonly image: string; readonly port: number;
    readonly containerName: string; readonly volumeName: string };
}
const invalid = (): never => { throw new Error('M2_FIXTURE_ALLOCATION_INVALID'); };
/** One canonical claim identifies one neutral attempt. Retained predecessors
 * stay outside its read-only pre/post inventory; no prefix deletion is needed. */
export function m2QueryFixturePrefix(claimId:string):string {
  if(typeof claimId!=='string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(claimId))invalid();
  return `neutral-m2-${claimId.replaceAll('-','')}`;
}

const dns = (value: string) => typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(value);
/** Trusted maintained source only; this is not a parser/security boundary for
 * arbitrary app code. Literal seams fail closed when the fixture evolves. */
export function renderM2QueryFixtureSource(template: string, allocation: M2QueryFixtureAllocation): string {
  if (![allocation.application, allocation.namespace, allocation.eventLogName, allocation.hostName,
    allocation.postgres.containerName, allocation.postgres.volumeName,
    allocation.cursorPrefix + '-alpha-cursors', allocation.cursorPrefix + '-beta-cursors'].every(dns)
    || typeof allocation.postgres.context !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(allocation.postgres.context)
    || typeof allocation.postgres.image !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*@sha256:[a-f0-9]{64}$/u.test(allocation.postgres.image)) invalid();
  const ports = [allocation.hostPort, allocation.alphaPort, allocation.betaPort, allocation.postgres.port];
  if (ports.some(port => !Number.isSafeInteger(port) || port < 1 || port > 65_535) || new Set(ports).size !== 4) invalid();
  const literal = (value: string) => JSON.stringify(value);
  let source = template;
  const replace = (old: string, next: string, expected = 1) => {
    if (source.split(old).length - 1 !== expected) throw new Error('M2_FIXTURE_TEMPLATE_CHANGED');
    source = source.split(old).join(next);
  };
  // Namespace before the shorter application name; all exact audience literals
  // move together. No ambient config or partial audience/name replacement.
  replace("'native-m2-query-system'", literal(allocation.namespace), 4);
  replace("'native-m2-query'", literal(allocation.application), 3);
  replace("context: 'inert-m2-daemon'", 'context: ' + literal(allocation.postgres.context));
  // biome-ignore lint/suspicious/noTemplateCurlyInString: match the maintained source expression without evaluating its placeholder.
  replace("`docker.io/library/postgres@sha256:${'a'.repeat(64)}`", literal(allocation.postgres.image));
  replace('port: 25493', 'port: ' + allocation.postgres.port);
  replace("'neutral-m2-postgres'", literal(allocation.postgres.containerName));
  replace("'neutral-m2-data'", literal(allocation.postgres.volumeName));
  replace("'neutral-m2-events'", literal(allocation.eventLogName));
  replace("ApplicationHost.managed({ name: 'neutral-m2-host' })",
    'ApplicationHost.managed({ name: ' + literal(allocation.hostName) + ', port: ' + allocation.hostPort + ' })');
  for (const role of ['alpha', 'beta'] as const) replace("cursorSecret: { name: 'neutral-" + role + "-cursors', key: 'key' }",
    'cursorSecret: { name: ' + literal(allocation.cursorPrefix + '-' + role + '-cursors') + ", key: 'key' }, port: "
      + (role === 'alpha' ? allocation.alphaPort : allocation.betaPort));
  return source;
}
