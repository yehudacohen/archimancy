import { readFile } from 'node:fs/promises';
import { defineAnalytics } from '@archimancy/client/analytics';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { PgDialect } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { readAnalyticsSnapshot, readAnalyticsSummary, readExpiredAnalytics } from '../src/analytics/snapshot.js';
import { analyticsConsent, analyticsEvents } from '../src/analytics/schema.js';
import { applicationAuthorityAudit } from '@archimancy/operations/audit-schema';

const definition = defineAnalytics({
  name: 'neutral',
  consentVersion: 'policy-v1',
  events: {
    link_selected: { source: 'server', properties: { reference: 'reference', program: 'reference' } },
    checkout_confirmed: { source: 'server', consent: 'anonymous', properties: { reference: 'reference', program: 'reference' } },
    mcp_tool_call: { source: 'server', properties: { tool: 'label' } },
  },
  mcp: { event: 'mcp_tool_call' },
  funnel: ['page_view', 'link_selected'],
  conversions: {
    checkouts: {
      click: { event: 'link_selected', reference: 'reference', program: 'program' },
      outcome: { event: 'checkout_confirmed', reference: 'reference', program: 'program' },
    },
  },
});

it('finds expired rows only for the selected app and keeps grants while any event references them', async () => {
  const engine = new PGlite();
  try {
    const migration = new URL('../../../examples/identity-start/drizzle/0002_first_party_analytics.sql', import.meta.url);
    await engine.exec(await readFile(migration, 'utf8'));
    const db = drizzle(engine);
    const before = '2026-01-08T00:00:00.000Z';
    const expiresAt = '2026-01-07T00:00:00.000Z';
    const grant = { application: definition.name, expiresAt, version: definition.consentVersion, revoked: true };
    await db.insert(analyticsConsent).values([
      { ...grant, id: 'referenced' },
      { ...grant, id: 'unused' },
      { ...grant, id: 'outside', application: 'other' },
      { ...grant, id: 'active', expiresAt: '2026-01-09T00:00:00.000Z', revoked: false },
    ]);
    const event = {
      application: definition.name, expiresAt, occurredAt: '2026-01-01T00:00:00.000Z',
      source: 'browser' as const, event: 'page_view', properties: {},
    };
    await db.insert(analyticsEvents).values([
      { ...event, id: 'old', consent: 'referenced' },
      { ...event, id: 'other', application: 'other' },
      { ...event, id: 'retained', expiresAt: '2026-01-09T00:00:00.000Z' },
    ]);
    await expect(readExpiredAnalytics({
      async execute(query) { return (await db.execute(query)).rows; },
    }, definition.name, before)).resolves.toEqual({ events: ['old'], grants: ['unused'] });
  } finally {
    await engine.close();
  }
});

it('reads bounded traffic dimensions, ordered funnel, exact outcome joins and consented tool use', async () => {
  const engine = new PGlite();
  try {
    const migration = new URL('../../../examples/identity-start/drizzle/0002_first_party_analytics.sql', import.meta.url);
    await engine.exec(await readFile(migration, 'utf8'));
    await engine.exec(`
      create table archimancy_authority_audit (
        id text primary key, application text not null, document jsonb not null, occurred_at timestamptz not null
      );
    `);
    const db = drizzle(engine);
    const application = definition.name;
    const expiresAt = '2026-01-15T00:00:00.000Z';
    const occurredAt = '2026-01-02T00:00:00.000Z';
    const page = {
      application, expiresAt, occurredAt, event: 'page_view', source: 'browser' as const,
      route: '/item/$item', referrer: 'https://referrer.example.test', device: 'desktop', country: 'US',
      properties: { utm_source: 'newsletter' },
    };
    const click = {
      application, expiresAt, occurredAt: '2026-01-03T00:00:00.000Z',
      event: 'link_selected', source: 'server' as const, properties: { reference: 'r1', program: 'p1' },
    };
    const outcome = {
      application, expiresAt, occurredAt: '2026-01-04T00:00:00.000Z',
      event: 'checkout_confirmed', source: 'server' as const, properties: { reference: 'r1', program: 'p1' },
    };
    await db.insert(analyticsConsent).values([
      { application, expiresAt, id: 'active', version: 'policy-v1', revoked: false },
      { application, expiresAt, id: 'withdrawn', version: 'policy-v1', revoked: true },
    ]);
    await db.insert(analyticsEvents).values([
      { ...page, id: 'one', visit: 'v1', consent: 'active' },
      { ...page, id: 'two', visit: 'v1', consent: 'active' },
      { ...page, id: 'three', visit: 'v2' },
      { ...page, id: 'four', visit: 'v3', consent: 'withdrawn' },
      { ...page, id: 'five', visit: 'other', application: 'other' },
      { ...page, id: 'expired', visit: 'expired', expiresAt: occurredAt },
      { ...click, id: 'click-1', consent: 'active' },
      { ...click, id: 'click-2', consent: 'withdrawn', properties: { reference: 'r2', program: 'p1' } },
      { ...outcome, id: 'outcome-1' },
      { ...outcome, id: 'outcome-2', properties: { reference: 'r2', program: 'p1' } },
      { ...outcome, id: 'outcome-3', properties: { reference: 'r1', program: 'p2' } },
    ]);
    await db.insert(applicationAuthorityAudit).values([
      { id: 'tool-1', application, occurredAt, document: {
        kind: 'mcp.tool-call', details: { tool: 'list_items', outcome: 'complete', analyticsConsentVersion: 'policy-v1' },
      } },
      { id: 'tool-2', application, occurredAt, document: {
        kind: 'mcp.tool-call', details: { tool: 'list_items', outcome: 'complete' },
      } },
    ]);
    const result = await readAnalyticsSnapshot({
      async execute(query) {
        return (await db.execute(query)).rows;
      },
    }, definition, 7, new Date('2026-01-07T00:00:00.000Z'));
    expect(result).toMatchObject({
      visits: 2,
      pageViews: 3,
      referrers: [{ value: 'https://referrer.example.test', count: 3 }],
      pages: [{ value: '/item/$item', count: 3 }],
      utm: [{ value: 'source: newsletter', count: 3 }],
      devices: [{ value: 'desktop', count: 3 }],
      countries: [{ value: 'US', count: 3 }],
      funnel: [{ event: 'page_view', reached: 2 }, { event: 'link_selected', reached: 1 }],
      conversions: [{ name: 'checkouts', count: 1 }],
      tools: [{ value: 'list_items', count: 1 }],
    });

    const dialect = new PgDialect();
    const summary = await readAnalyticsSummary({
      async execute(query) {
        expect(dialect.sqlToQuery(query).sql).not.toMatch(/\b(?:properties|referrer|archimancy_authority_audit)\b|e\.\*/u);
        return (await db.execute(query)).rows;
      },
    }, definition, 7, new Date('2026-01-07T00:00:00.000Z'));
    expect(summary).toEqual({
      from: result.from, until: result.until, visits: result.visits, pageViews: result.pageViews, funnel: result.funnel,
    });
  } finally {
    await engine.close();
  }
});
