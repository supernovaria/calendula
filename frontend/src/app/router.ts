/**
 * URL ↔ page. The four pages from Overview to Settings live in one vertical scroller (UI-DESIGN 2), the calendar on its own; sub-pages
 * (/sources/:id, /sources/templates, /settings/advanced) replace the stack while open.
 * Pages and sub-pages are registered in src/pages/index.ts.
 *
 * `path` is always the app path ('/sources'). In the demo the URL carries a '/demo' prefix
 * (lib/demo.ts): navigate() adds it, popstate strips it, and links get it from hrefFor().
 */
import type { ComponentType } from 'preact';
import { signal } from '@preact/signals';
import type { IconName } from '../components/icons';
import { MOCK_AVAILABLE } from '../api/client';
import { appPath, urlPath } from '../lib/demo';

export interface PageDef {
  id: string;
  /** '/overview' */
  path: string;
  title: string;
  icon: IconName;
  /** Its digit shortcut, '1'–'5'. */
  key: string;
  component: ComponentType;
  /** Extra words for the Ctrl+K search. */
  keywords?: string[];
}

export interface SubPageDef {
  /** '/sources/:id' — literal segments win over params when both match. */
  pattern: string;
  /** The page it belongs to (its back link and the selected menu item). */
  parent: string;
  /** Shown in search; omitted for pages that need a param. */
  title?: string;
  /** Extra words search matches (key settings on the sub-page). */
  keywords?: string[];
  component: ComponentType<{ params: Record<string, string> }>;
}

export const path = signal(typeof location === 'undefined' ? '/' : appPath(location.pathname));

/** The `href` for an app path ('/sources' → '/demo/sources' in the demo). */
export const hrefFor = (p: string) => urlPath(p);

/**
 * Mock builds keep `?mock…` (and its `theme`, `push` … switches) while moving around, so a mock
 * session stays one. The real app drops the query: what Google's return left (`?linked=`) has
 * been read by then and mustn't follow every page.
 */
function withSearch(p: string): string {
  const u = urlPath(p);
  return typeof location === 'undefined' || !MOCK_AVAILABLE ? u : u + location.search;
}

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (to === path.value) return;
  if (opts.replace) history.replaceState(null, '', withSearch(to));
  else history.pushState(null, '', withSearch(to));
  path.value = to;
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => { path.value = appPath(location.pathname); });
}

export function matchPattern(pattern: string, p: string): Record<string, string> | null {
  const a = pattern.split('/').filter(Boolean);
  const b = p.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.startsWith(':')) {
      try { params[a[i]!.slice(1)] = decodeURIComponent(b[i]!); } catch { return null; }
    } else if (a[i] !== b[i]) return null;
  }
  return params;
}

/** The sub-page for a path, literal patterns first. */
export function matchSubPage(subs: SubPageDef[], p: string): { def: SubPageDef; params: Record<string, string> } | null {
  const ordered = [...subs].sort((x, y) => (x.pattern.includes(':') ? 1 : 0) - (y.pattern.includes(':') ? 1 : 0));
  for (const def of ordered) {
    const params = matchPattern(def.pattern, p);
    if (params) return { def, params };
  }
  return null;
}

/** The top-level page id a path belongs to ('/' and unknown paths → the first page). */
export function pageIdFor(pages: PageDef[], p: string): string {
  const first = p.split('/').filter(Boolean)[0];
  return pages.find((x) => x.path === `/${first}`)?.id ?? pages[0]!.id;
}

export const isStackPath = (pages: PageDef[], p: string) => p === '/' || pages.some((x) => x.path === p);

/** The page in view in the stack (follows scrolling). */
export const activePage = signal<string>('overview');
