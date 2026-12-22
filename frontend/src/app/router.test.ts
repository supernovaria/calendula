import { describe, expect, it } from 'vitest';
import { matchSubPage, pageIdFor, type PageDef, type SubPageDef } from './router';

const C = () => null;
const pages = ['overview', 'sources', 'travel', 'settings'].map((id, i) => ({ id, path: `/${id}`, title: id, icon: 'compass', key: String(i + 1), component: C })) as PageDef[];
const subs: SubPageDef[] = [
  { pattern: '/sources/:id', parent: 'sources', component: C },
  { pattern: '/sources/templates', parent: 'sources', component: C },
  { pattern: '/settings/advanced', parent: 'settings', component: C },
];

describe('routes', () => {
  it('prefers literal sub-pages over params', () => {
    expect(matchSubPage(subs, '/sources/templates')?.def.pattern).toBe('/sources/templates');
    expect(matchSubPage(subs, '/sources/src_1')?.params).toEqual({ id: 'src_1' });
    expect(matchSubPage(subs, '/travel/x')).toBeNull();
  });
  it('maps paths to stack pages', () => {
    expect(pageIdFor(pages, '/travel')).toBe('travel');
    expect(pageIdFor(pages, '/')).toBe('overview');
    expect(pageIdFor(pages, '/sources/src_1')).toBe('sources');
  });
});

import { sameOriginPath } from './service-worker';

describe('notification taps', () => {
  it('only go to paths on this site', () => {
    const o = 'https://cal.example';
    expect(sameOriginPath('/sources/a%2Fb', o)).toBe('/sources/a%2Fb');
    expect(sameOriginPath('/travel?x=1', o)).toBe('/travel');
    expect(sameOriginPath('//evil.example/', o)).toBe(null);
    expect(sameOriginPath('/\\evil.example', o)).toBe(null);
    expect(sameOriginPath('https://evil.example/', o)).toBe(null);
    expect(sameOriginPath(42, o)).toBe(null);
  });
});
