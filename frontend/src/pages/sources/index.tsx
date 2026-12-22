/**
 * Sources (UI-SPEC 2.2–2.5): the list in the page stack; one source and the rule templates
 * as sub-pages. Regular events are created from "+ Add source".
 */
import type { PageDef, SubPageDef } from '../../app/router';
import { OneSourcePage } from './OneSource';
import { SourcesPage } from './SourcesList';
import { TemplatesPage } from './Templates';
import './sources.css';

export const page: PageDef = {
  id: 'sources', path: '/sources', title: 'Sources', icon: 'river', key: '2', component: SourcesPage,
  keywords: ['calendars', 'links', 'ical', 'add source', 'regular event', 'maybe'],
};

export const subpages: SubPageDef[] = [
  { pattern: '/sources/templates', parent: 'sources', title: 'Rule templates', component: TemplatesPage, keywords: ['rules', 'default template'] },
  { pattern: '/sources/:id', parent: 'sources', component: OneSourcePage },
];
