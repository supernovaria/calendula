/**
 * The page registry. Adding a page: make a folder under src/pages/ whose index.tsx exports
 * `page` (and `subpages` if it has any), then add it here. Order = menu order = stack order.
 */
import type { PageDef, SubPageDef } from '../app/router';
import * as overview from './overview';
import * as sources from './sources';
import * as travel from './travel';
import * as settings from './settings';

export const PAGES: PageDef[] = [overview.page, sources.page, travel.page, settings.page];

export const SUBPAGES: SubPageDef[] = [...sources.subpages, ...travel.subpages, ...settings.subpages];
