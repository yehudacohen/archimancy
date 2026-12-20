import type { ApplicationQueryAdmissionPrincipal } from '@archimancy/core';
import type { AnalyticsDefinition, AnalyticsDimension, AnalyticsEvents, AnalyticsSnapshot } from '@archimancy/client/analytics';
import { applicationAuthorityAudit } from '@archimancy/operations/audit-schema';
import { type } from 'arktype';
import { type SQL, sql } from 'drizzle-orm';
import { analyticsConsent, analyticsEvents } from './schema.js';

interface AnalyticsReader {
  execute(query: SQL): PromiseLike<readonly Record<string, unknown>[]>;
}
const dayMs = 86_400_000;
const count = 'number.integer >= 0';
const trafficRows = type({ visits: count, page_views: count }).array();
const dimensionRows = type({ dimension: 'string', value: 'string', count }).array();
const conversionRows = type({ count }).array();
const funnelRows = type({ event: 'string', reached: count }).array();
const toolRows = type({ value: 'string', count, total: count }).array();
const expiredRows = type({ events: 'string[]', grants: 'string[]' }).array();

export async function readExpiredAnalytics(db: AnalyticsReader, application: string, before: string) {
  const rows = await db.execute(sql`
    select array(
      select e.id from ${analyticsEvents} e
      where e.application = ${application} and e.expires_at <= ${before}::timestamptz
      order by e.expires_at, e.id limit 100
    ) as events, array(
      select c.id from ${analyticsConsent} c
      where c.application = ${application} and c.expires_at <= ${before}::timestamptz
        and not exists (select 1 from ${analyticsEvents} e where e.consent = c.id)
      order by c.expires_at, c.id limit 100
    ) as grants
  `);
  return expiredRows.assert(rows)[0] ?? { events: [], grants: [] };
}

export function authorizeAnalyticsSnapshot(
  principal: ApplicationQueryAdmissionPrincipal,
  operatorRole: string,
  interactive: boolean,
): boolean {
  if (!principal.roles?.includes(operatorRole)) return false;
  if (!interactive) return true;
  return (principal.kind === 'human' || principal.kind === 'external')
    && Boolean(principal.id && principal.identity?.id && principal.identity.kind === principal.kind
      && principal.identity.issuer && principal.identity.subject);
}

function analyticsWindow(
  definition: Pick<AnalyticsDefinition<AnalyticsEvents>, 'name' | 'consentVersion'>,
  days: number,
  now: Date,
  columns: SQL,
) {
  const until = now.toISOString();
  const from = new Date(now.getTime() - days * dayMs).toISOString();
  const kept = sql`
    select ${columns} from ${analyticsEvents} e
    where e.application = ${definition.name} and e.expires_at > ${until}::timestamptz
    and (e.consent is null or exists (
      select 1 from ${analyticsConsent} c
      where c.id = e.consent and not c.revoked and c.expires_at > ${until}::timestamptz
        and c.version = ${definition.consentVersion} and c.application = e.application
    ))
  `;
  const observed = sql`
    select *, coalesce(consent, visit) as subject from kept
    where occurred_at >= ${from}::timestamptz and occurred_at < ${until}::timestamptz
  `;
  return { from, until, kept, observed };
}

async function readTraffic(db: AnalyticsReader, kept: SQL, observed: SQL) {
  const rows = trafficRows.assert(await db.execute(sql`
    with kept as (${kept}), observed as (${observed})
    select count(distinct visit)::int as visits, count(*)::int as page_views
    from observed where event = 'page_view'
  `));
  return { visits: rows[0]?.visits ?? 0, pageViews: rows[0]?.page_views ?? 0 };
}

/** A traffic and funnel read for callers that do not need dimensions, conversions or tool activity. */
export async function readAnalyticsSummary<T extends AnalyticsEvents>(
  db: AnalyticsReader,
  definition: Pick<AnalyticsDefinition<T>, 'name' | 'consentVersion' | 'funnel'>,
  days: number,
  now = new Date(),
): Promise<Pick<AnalyticsSnapshot, 'from' | 'until' | 'visits' | 'pageViews' | 'funnel'>> {
  const { from, until, kept, observed } = analyticsWindow(
    definition, days, now, sql`e.id, e.event, e.occurred_at, e.visit, e.consent`,
  );
  const [traffic, funnel] = await Promise.all([
    readTraffic(db, kept, observed),
    readFunnel(db, kept, observed, definition.funnel ?? []),
  ]);
  return { from, until, ...traffic, funnel };
}

export async function readAnalyticsSnapshot<T extends AnalyticsEvents>(
  db: AnalyticsReader,
  definition: AnalyticsDefinition<T>,
  days: number,
  now = new Date(),
): Promise<AnalyticsSnapshot> {
  const { from, until, kept, observed } = analyticsWindow(definition, days, now, sql`e.*`);
  const [traffic, groups, funnel, conversions, mcp] = await Promise.all([
    readTraffic(db, kept, observed),
    db.execute(sql`
      with kept as (${kept}), observed as (${observed}), terms as (
        select dimension, value, count(*)::int as count
        from observed
        cross join lateral (values
          ('events', event),
          ('pages', route),
          ('referrers', referrer),
          ('devices', device),
          ('countries', country),
          ('utm', 'source: ' || (properties ->> 'utm_source')),
          ('utm', 'medium: ' || (properties ->> 'utm_medium')),
          ('utm', 'campaign: ' || (properties ->> 'utm_campaign')),
          ('utm', 'term: ' || (properties ->> 'utm_term')),
          ('utm', 'content: ' || (properties ->> 'utm_content'))
        ) as dimensions(dimension, value)
        where value is not null
        group by dimension, value
      ), ranked as (
        select *, row_number() over (partition by dimension order by count desc, value) as rank
        from terms
      )
      select dimension, value, count from ranked where rank <= 20
      order by dimension, rank
    `).then(rows => dimensionRows.assert(rows)),
    readFunnel(db, kept, observed, definition.funnel ?? []),
    Promise.all(Object.entries(definition.conversions ?? {}).map(async ([name, { click, outcome }]) => {
      const program = click.program && outcome.program
        ? sql`and original.program = result.properties ->> ${outcome.program}`
        : sql``;
      const rows = await db.execute(sql`
        with kept as (${kept})
        select count(*)::int as count
        from kept result
        join (
          select properties ->> ${click.reference} as reference,
                 ${click.program ? sql`properties ->> ${click.program}` : sql`null::text`} as program,
                 min(occurred_at) as occurred_at
          from kept where event = ${click.event}
          group by 1, 2
        ) original on original.reference = result.properties ->> ${outcome.reference}
            and original.occurred_at <= result.occurred_at ${program}
        where result.event = ${outcome.event} and result.occurred_at < ${until}::timestamptz
          and original.occurred_at >= ${from}::timestamptz and original.occurred_at < ${until}::timestamptz
      `);
      return { name, count: conversionRows.assert(rows)[0]?.count ?? 0 };
    })),
    readMcpCalls(db, definition, from, until),
  ]);
  function dimension(name: string): readonly AnalyticsDimension[] {
    return groups.filter(row => row.dimension === name).map(({ value, count }) => ({ value, count }));
  }
  const outcomes = new Set<string>(Object.values(definition.conversions ?? {}).map(({ outcome }) => outcome.event));
  return {
    from,
    until,
    ...traffic,
    pages: dimension('pages'),
    referrers: dimension('referrers'),
    utm: dimension('utm'),
    devices: dimension('devices'),
    countries: dimension('countries'),
    funnel,
    conversions,
    events: [
      ...dimension('events').filter(row => !outcomes.has(row.value) && row.value !== definition.mcp?.event),
      ...(definition.mcp ? [{ value: definition.mcp.event, count: mcp.total }] : []),
    ],
    tools: mcp.tools,
  };
}

async function readFunnel(
  db: AnalyticsReader,
  kept: ReturnType<typeof sql>,
  observed: ReturnType<typeof sql>,
  eventNames: readonly string[],
): Promise<AnalyticsSnapshot['funnel']> {
  if (!eventNames.length) return [];
  const names = sql.join(eventNames.map(name => sql`${name}::text`), sql`, `);
  const rows = await db.execute(sql`
    with recursive kept as (${kept}), observed as (${observed}),
    steps as (select event, ordinal from unnest(array[${names}]) with ordinality as names(event, ordinal)),
    history as (
      select subject, array_agg(event order by occurred_at, id) as events
      from observed where subject is not null and event in (select event from steps)
      group by subject
    ), chain as (
      select subject, events, array_position(events, ${eventNames[0]}) as position, 1::bigint as ordinal
      from history
      union all
      select chain.subject, chain.events,
             array_position(chain.events, steps.event, chain.position + 1), steps.ordinal
      from chain join steps on steps.ordinal = chain.ordinal + 1
      where chain.position is not null
    )
    select steps.event, count(chain.position)::int as reached
    from steps left join chain using (ordinal)
    group by steps.event, steps.ordinal order by steps.ordinal
  `);
  return funnelRows.assert(rows);
}

async function readMcpCalls<T extends AnalyticsEvents>(
  db: AnalyticsReader,
  definition: AnalyticsDefinition<T>,
  from: string,
  until: string,
): Promise<{ readonly tools: readonly AnalyticsDimension[]; readonly total: number }> {
  if (!definition.mcp) return { tools: [], total: 0 };
  const cutoff = new Date(Math.max(Date.parse(from), Date.parse(until) - (definition.retentionDays ?? 30) * dayMs)).toISOString();
  const rows = toolRows.assert(await db.execute(sql`
    select document -> 'details' ->> 'tool' as value, count(*)::int as count,
           sum(count(*)) over ()::int as total
    from ${applicationAuthorityAudit}
    where application = ${definition.name} and occurred_at >= ${cutoff}::timestamptz
      and occurred_at < ${until}::timestamptz and document ->> 'kind' = 'mcp.tool-call'
      and document -> 'details' ->> 'analyticsConsentVersion' = ${definition.consentVersion}
      and document -> 'details' ->> 'outcome' = 'complete'
      and document -> 'details' ->> 'tool' is not null
    group by value order by count desc, value limit 20
  `));
  return { tools: rows.map(({ value, count }) => ({ value, count })), total: rows[0]?.total ?? 0 };
}
