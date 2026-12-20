import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import type { ApplicationQueryOperationState } from '@archimancy/client';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

function data() {
  return {
    canManageBilling: true,
    subscription: null,
    plans: [{ id: 'neutral-free', name: 'Neutral included plan', description: 'Included', priceMicrounits: 0, currency: 'usd', interval: 'month' },
      { id: 'neutral-paid', name: 'Neutral paid plan', description: 'Paid', priceMicrounits: 5_000_000, currency: 'usd', interval: 'month' }],
    budget: null, entitlements: [], history: [],
    usage: { inputTokens: 17, outputTokens: 3, costMicrounits: 2_000_000,
      reservedTokens: 0, reservedCostMicrounits: 0, unpricedFacts: 0, providerActivity: [] },
  };
}
type MutableReadState = { -readonly [K in keyof ApplicationQueryOperationState<ReturnType<typeof data>>]: ApplicationQueryOperationState<ReturnType<typeof data>>[K] };
type Family = 'product' | 'research';
type View = 'BillingDashboardView' | 'UsageDashboardView';
const programs = new Map<Family, Promise<string>>();
function program(family: Family): Promise<string> {
  let pending = programs.get(family);
  if (!pending) {
    pending = (async () => {
      const source = await readFile(new URL(`../src/templates/${family}/src/features/billing-view.tsx.tmpl`, import.meta.url), 'utf8');
      const file = ts.createSourceFile('billing-view.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      // Only import bindings are replaced. Execute the complete actual template
      // component/helper bodies under real React SSR, not copied gating logic.
      const body = file.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getFullText(file)).join('\n');
      return ts.transpileModule(body, { fileName: 'billing-view.tsx', compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React,
      } }).outputText;
    })();
    programs.set(family, pending);
  }
  return pending;
}

async function fixture(family: Family, view: View) {
  const command = vi.fn().mockResolvedValue(undefined);
  const mutation = Object.assign(command, { pending: false });
  const refresh = vi.fn().mockResolvedValue(undefined);
  const state: MutableReadState = {
    data: data(), phase: 'ready', stale: false, revision: 1, error: undefined, updatesError: undefined, refresh,
  };
  const clicks = new Map<string, unknown>();
  const text = (value: unknown): string => typeof value === 'string' ? value : Array.isArray(value) ? value.map(text).join('') : '';
  const element = (...args: unknown[]): React.ReactElement => {
    const [tag, props, ...children] = args;
    if (tag === 'button' && props && typeof props === 'object') {
      const handler = Reflect.get(props, 'onClick');
      if (typeof handler === 'function') clicks.set(text(children), handler);
    }
    return Reflect.apply(React.createElement, undefined, args);
  };
  const box = (tag: string) => (props: Record<string, unknown>) => element(tag, props, props.children);
  const exports: Record<string, unknown> = {};
  runInNewContext(await program(family), {
    exports, React: { ...React, createElement: element }, useState: React.useState,
    BillingDashboard: () => ({ useQuery: () => state }),
    readAgenticWorkspaceSelection: () => 'neutral-workspace',
    WorkspaceBudgetPolicy: { create: { useMutation: () => mutation }, update: { useMutation: () => mutation } },
    CancelSubscription: command, ChangeSubscription: command, OpenBillingPortal: command,
    ResumeSubscription: command, StartCheckout: command,
    Badge: box('span'), Button: box('button'), Card: box('section'), Checkbox: box('input'),
    EmptyState: (props: Record<string, unknown>) => element('aside', null, props.title, props.description),
    Input: box('input'), PageHeader: (props: Record<string, unknown>) => element('header', null, props.title),
    RouteState: (props: Record<string, unknown>) => element('aside', null, props.title, props.description, props.action),
    Skeleton: () => element('div', { 'data-loading': true }),
  }, { timeout: 1000 });
  const candidate = exports[view];
  if (typeof candidate !== 'function') throw new Error('Missing actual template component');
  const component = candidate;
  function Component() {
    const node: unknown = Reflect.apply(component, undefined, []);
    if (!React.isValidElement(node)) throw new Error('Template did not return a React element');
    return node;
  }
  return {
    state, command, refresh,
    render() { clicks.clear(); return renderToStaticMarkup(React.createElement(Component)); },
    click(label: string) {
      const handler = clicks.get(label);
      if (typeof handler !== 'function') throw new Error(`Missing selected read control ${label}`);
      return Reflect.apply(handler, undefined, []);
    },
  };
}

// Controlled public query-state and UI import seams only. No query transport,
// mutation/provider effect, browser, generated consumer or application is run.
// typecast: Keep the two maintained template-family fixture names literal.
for (const family of ['product', 'research'] as const) {
  const views: readonly View[] = family === 'product' ? ['BillingDashboardView', 'UsageDashboardView'] : ['BillingDashboardView'];
  for (const view of views) describe(`${family} ${view} read evidence`, () => {
    // typecast: Preserve exact query-state fixture values for the read-evidence matrix.
    it.each(['idle', 'loading', 'reconnecting', 'error'] as const)('hides cached data and mutation controls during %s', async phase => {
      const f = await fixture(family, view);
      f.state.phase = phase;
      const html = f.render();
      expect(html).not.toContain('Neutral included plan');
      expect(html).not.toContain('Choose Neutral paid plan');
      expect(html).not.toContain('Save budget');
      expect(html).not.toContain('No plan configured');
      expect(html).not.toContain('No usage yet');
      expect(html).not.toContain('recorded provider cost');
      expect(html).not.toContain('Pricing evidence complete');
      expect(html).toContain('Retry');
      expect(f.command).not.toHaveBeenCalled();
      expect(f.refresh).not.toHaveBeenCalled();
    });

    // typecast: Preserve the closed stale/error fixture cases; no read authority is inferred.
    it.each(['stale', 'error'] as const)('hides a ready snapshot with %s evidence', async problem => {
      const f = await fixture(family, view);
      if (problem === 'stale') f.state.stale = true;
      else f.state.error = new Error('private-read-detail');
      const html = f.render();
      expect(html).not.toContain('Neutral included plan');
      expect(html).not.toContain('Save budget');
      expect(html).not.toContain('private-read-detail');
      expect(html).not.toContain('No billing change was made');
      expect(html).toContain('Retry');
      expect(f.command).not.toHaveBeenCalled();
    });

    // typecast: Preserve the closed first-read phase fixture cases.
    it.each(['idle', 'loading', 'ready'] as const)('does not invent zero usage or absence for an unknown %s snapshot', async phase => {
      const f = await fixture(family, view);
      f.state.phase = phase; f.state.data = undefined;
      const html = f.render();
      expect(html.toLowerCase()).toContain('loading');
      expect(html).not.toContain('No plan configured');
      expect(html).not.toContain('No provider event has been reconciled');
      expect(html).not.toContain('No usage yet');
      expect(html).not.toContain('0 input tokens');
      expect(html).not.toContain('Save budget');
      expect(f.command).not.toHaveBeenCalled();
      expect(f.refresh).not.toHaveBeenCalled();
    });

    it('renders a bounded failed-first-read state with a read-only rejection-contained Retry', async () => {
      const f = await fixture(family, view);
      f.state.data = undefined; f.state.phase = 'error';
      f.state.error = new Error('private-read-detail');
      f.refresh.mockRejectedValueOnce(new Error('private-retry-detail'));
      const html = f.render();
      expect(html).toContain('temporarily unavailable');
      expect(html).not.toContain('private-read-detail');
      expect(html).not.toContain('No billing change was made');
      expect(html).not.toContain('Save budget');
      f.click('Retry');
      await Promise.resolve(); await Promise.resolve();
      expect(f.refresh).toHaveBeenCalledExactlyOnceWith();
      expect(f.command).not.toHaveBeenCalled();
    });

    it('keeps genuinely ready zero/empty evidence distinct from an unknown read', async () => {
      const f = await fixture(family, view);
      const zero = data();
      zero.usage.inputTokens = 0; zero.usage.outputTokens = 0; zero.usage.costMicrounits = 0;
      f.state.data = zero;
      const html = f.render();
      expect(html).not.toContain('temporarily unavailable');
      expect(html.toLowerCase()).not.toContain('loading');
      expect(html).toContain(view === 'UsageDashboardView' ? 'No usage yet' : 'Neutral included plan');
      expect(f.command).not.toHaveBeenCalled();
      expect(f.refresh).not.toHaveBeenCalled();
    });

    it('preserves current readable details and explicit read refresh without invoking a command', async () => {
      const f = await fixture(family, view);
      const html = f.render();
      expect(html).toContain(view === 'UsageDashboardView' ? 'Save budget' : 'Neutral included plan');
      const label = view === 'UsageDashboardView' ? 'Refresh usage evidence' : 'Refresh billing evidence';
      expect(html).toContain(label);
      expect(f.command).not.toHaveBeenCalled();
      expect(f.refresh).not.toHaveBeenCalled();
      f.click(label);
      await Promise.resolve();
      expect(f.refresh).toHaveBeenCalledExactlyOnceWith();
      expect(f.command).not.toHaveBeenCalled();
    });
  });
}
