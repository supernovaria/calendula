/**
 * The page registry. Adding a page: make a folder under src/pages/ whose index.tsx exports
 * `page` (and `subpages` if it has any), then add it here. Order = menu order = stack order.
 */
import type { PageDef, SubPageDef } from '../app/router';
import { demo } from '../lib/demo';
import * as overview from './overview';
import { CalendarEditor, CALENDAR_PAGE, editing } from './calendar-editor';
import * as sources from './sources';
import * as travel from './travel';
import * as settings from './settings';

/** The pages of the vertical stack. */
export const PAGES: PageDef[] = [overview.page, sources.page, travel.page, settings.page];

/**
 * The calendar stands outside the stack: it fills the window and scrolls by itself. Not in the
 * demo, whose own "Your calendar" (pages/calendar) shows what Calendula writes.
 */
export const CALENDAR: PageDef = {
  id: 'calendar', path: CALENDAR_PAGE, title: 'Calendar', key: '2', component: CalendarEditor,
  /** A shovel while its editor is on. */
  get icon() { return editing.value ? 'shovel' as const : 'calendar' as const; },
  keywords: ['events', 'edit', 'week', 'bulk', 'history', 'undo', 'trip', 'time away'],
};

/** The menu, in order. */
export const MENU: PageDef[] = demo ? PAGES : [overview.page, CALENDAR, sources.page, travel.page, settings.page];
// Digits follow the menu's order.
MENU.forEach((p, i) => { p.key = String(i + 1); });

export const SUBPAGES: SubPageDef[] = [...sources.subpages, ...travel.subpages, ...settings.subpages];
