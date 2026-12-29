/**
 * The page registry. Adding a page: make a folder under src/pages/ whose index.tsx exports
 * `page` (and `subpages` if it has any), then add it here. Order = menu order = stack order.
 */
import type { PageDef, SubPageDef } from '../app/router';
import * as overview from './overview';
import { CalendarEditor, CALENDAR_PAGE, editing } from './calendar-editor';
import * as sources from './sources';
import * as travel from './travel';
import * as settings from './settings';

/** The pages of the vertical stack. */
export const PAGES: PageDef[] = [overview.page, sources.page, travel.page, settings.page];

/**
 * The calendar stands outside the stack: it fills the window and scrolls by itself. It's for your
 * events; the pages of the stack are where Calendula itself is set up.
 */
export const CALENDAR: PageDef = {
  id: 'calendar', path: CALENDAR_PAGE, title: 'Calendar', key: '1', component: CalendarEditor,
  /** A shovel while its editor is on. */
  get icon() { return editing.value ? 'shovel' as const : 'calendar' as const; },
  keywords: ['events', 'edit', 'week', 'bulk', 'history', 'undo', 'trip', 'time away'],
};

/** The menu, in order: the calendar, then (below a line) the stack, in the order it scrolls. */
export const MENU: PageDef[] = [CALENDAR, ...PAGES];
// Digits follow the menu's order.
MENU.forEach((p, i) => { p.key = String(i + 1); });

export const SUBPAGES: SubPageDef[] = [...sources.subpages, ...travel.subpages, ...settings.subpages];
