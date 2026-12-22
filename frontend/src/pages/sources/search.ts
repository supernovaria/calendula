/** Ctrl+K entries for each source. Adds to the shared list without touching other pages' entries. */
import type * as T from '../../api/types';
import { extraSearchItems } from '../../app/App';
import { KIND_NAME, sourceTitle } from './logic';

const MINE = /^\/sources\/(?!templates$)[^/]+$/;

export function publishSourceSearch(sources: T.Source[]): void {
  const others = extraSearchItems.value.filter((i) => !MINE.test(i.path));
  extraSearchItems.value = [
    ...others,
    ...sources.map((s) => ({ label: sourceTitle(s), hint: `Source · ${KIND_NAME[s.kind]}`, path: `/sources/${encodeURIComponent(s.id)}` })),
  ];
}
