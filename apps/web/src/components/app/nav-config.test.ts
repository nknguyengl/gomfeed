import type { Permission } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

import { itemsSearchParams, leadsSearchParams, sourcesSearchParams } from '@/lib/search-params';

import { activeNavItem, NAV_GROUPS, navHref, navItem, visibleNavGroups } from './nav-config';

const WS = '6f1c2a8e-4b3d-4e5f-9a7b-1c2d3e4f5a6b';

describe('nav config', () => {
  it('builds hrefs below the workspace', () => {
    expect(navHref(WS, '')).toBe(`/w/${WS}`);
    expect(navHref(WS, 'leads')).toBe(`/w/${WS}/leads`);
  });

  it('keeps the dashboard active on its own path only', () => {
    expect(activeNavItem(`/w/${WS}`, WS)?.key).toBe('dashboard');
    expect(activeNavItem(`/w/${WS}/`, WS)?.key).toBe('dashboard');
    expect(activeNavItem(`/w/${WS}/unknown`, WS)).toBeUndefined();
  });

  it('keeps a screen active on the paths below it', () => {
    expect(activeNavItem(`/w/${WS}/leads`, WS)?.key).toBe('leads');
    expect(activeNavItem(`/w/${WS}/leads/abc`, WS)?.key).toBe('leads');
    expect(activeNavItem(`/w/${WS}/leadsx`, WS)).toBeUndefined();
  });

  it('keeps Unknown posts apart from Outreach above it', () => {
    expect(activeNavItem(`/w/${WS}/outreach`, WS)?.key).toBe('outreach');
    expect(activeNavItem(`/w/${WS}/outreach/unknown`, WS)?.key).toBe('unknownPosts');
    expect(activeNavItem(`/w/${WS}/settings/members`, WS)?.key).toBe('members');
  });

  it('gates the entries as the hub gates their pages', () => {
    const keys = (granted: readonly Permission[]) =>
      visibleNavGroups((p) => granted.includes(p), { workspaceLlm: true }).flatMap((g) => g.items.map((i) => i.key));
    // A viewer keeps Members and Workspace (read only) and their own API keys, but none of the admin pages.
    expect(keys(['workspace:read', 'lead:read'])).toEqual([
      'dashboard', 'sources', 'items', 'leads', 'outreach', 'unknownPosts', 'replies', 'agents', 'accounts',
      'members', 'workspace', 'leadSettings', 'outreachSettings', 'apiKeys', 'myLinks',
    ]);
    // Without lead:read the whole Leads group goes, and its settings with it.
    expect(keys([])).toEqual(['dashboard', 'sources', 'items', 'agents', 'accounts', 'members', 'workspace', 'apiKeys', 'myLinks']);
    expect(keys(['llm:manage', 'secret:manage', 'audit:read'])).toEqual(
      expect.arrayContaining(['llm', 'integrations', 'audit']),
    );
    // The audit log is a data screen beside the agents, not a settings page.
    expect(NAV_GROUPS.find((g) => g.key === 'operations')?.items.map((i) => i.key)).toContain('audit');
    expect(NAV_GROUPS.find((g) => g.key === 'settings')?.items.map((i) => i.key)).not.toContain('audit');
    expect(visibleNavGroups(() => false, { workspaceLlm: true }).map((g) => g.key)).toEqual([undefined, 'collect', 'operations', 'settings']);
  });

  it('hides the LLM settings when the hub runs every workspace on its own provider', () => {
    const keys = (workspaceLlm: boolean) =>
      visibleNavGroups(() => true, { workspaceLlm }).flatMap((g) => g.items.map((i) => i.key));
    expect(keys(true)).toContain('llm');
    expect(keys(false)).not.toContain('llm');
    expect(keys(false)).toContain('integrations');
  });

  it('finds every entry by its key', () => {
    for (const item of NAV_GROUPS.flatMap((g) => g.items)) expect(navItem(item.key)).toBe(item);
  });

  it('offers only shortcuts the screen itself reads', () => {
    const parsers: Record<string, Record<string, { parse: (value: string) => unknown }>> = {
      sources: sourcesSearchParams,
      items: itemsSearchParams,
      leads: leadsSearchParams,
    };
    for (const item of NAV_GROUPS.flatMap((g) => g.items)) {
      for (const shortcut of item.shortcuts ?? []) {
        const screen = parsers[item.segment];
        expect(screen, item.key).toBeDefined();
        for (const [name, value] of new URLSearchParams(shortcut.query)) {
          expect(screen?.[name]?.parse(value) ?? null, shortcut.query).not.toBeNull();
        }
      }
    }
  });
});
