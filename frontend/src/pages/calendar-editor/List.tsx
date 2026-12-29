/** Search results across weeks, as a table: select with a click, Ctrl, Shift or by dragging over rows. */
import { Icon } from '../../components/icons';
import { cx } from '../../lib/cx';
import { colourOf } from './colours';
import { drag, eventMenu } from './Menu';
import { clock, dayText, inStrip, length, nameOf, plural } from './model';
import * as store from './store';
import { editing, S } from './store';

const QUICK: Array<[string, string]> = [
  ['location:none', 'No location'], ['is:repeating', 'Repeating'], ['is:past -is:done', 'Past, not ticked'], ['is:upcoming', 'Upcoming'], ['is:unanswered', 'Unanswered'],
  ['length:>1h30', 'Over 1 h 30'], ['is:trip', 'Trips'], ['is:unfinished', 'Unfinished'],
];
/** More rows than this aren't drawn; "select all" still takes them. */
const MAX_ROWS = 600;

export function List() {
  store.tick.value;
  const l = store.shown();
  const n = l.filter((e) => S.sel.has(e.uid)).length;
  const down = (a: PointerEvent) => {
    const el = a.target as HTMLElement;
    if (el.closest('button')) return;
    const uid = el.closest<HTMLElement>('[data-uid]')?.dataset.uid;
    if (!uid || !editing.value) return;
    if (a.button === 2) {
      const up = (m: PointerEvent) => { removeEventListener('pointerup', up); eventMenu(m, uid); };
      addEventListener('pointerup', up);
      return;
    }
    if (a.button) return;
    const touch = a.pointerType === 'touch';
    const adding = a.ctrlKey || a.metaKey || !!el.closest('[data-check]') || (touch && S.sel.size > 0);
    const extending = a.shiftKey;
    const field = el.closest<HTMLElement>('[data-field]')?.dataset.field as store.Field | undefined;
    const base = new Set(adding || extending ? S.sel : []);
    const was = S.sel.has(uid);
    const anchor = S.anchor;
    let rows = false;
    if (!touch) store.save();
    const move = (m: PointerEvent) => {
      if (touch || (!rows && Math.hypot(m.clientX - a.clientX, m.clientY - a.clientY) < 5)) return;
      rows = true;
      const o = document.elementFromPoint(m.clientX, m.clientY)?.closest<HTMLElement>('tr[data-uid]')?.dataset.uid;
      if (!o) return;
      S.anchor = uid;
      S.sel = new Set([...base, ...store.rangeTo(o)]);
      store.bump();
    };
    const before = new Set(S.sel);
    const up = (m: Event | null) => {
      drag.cancel = null;
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
      if (!m || m.type === 'pointercancel') { S.sel = new Set(['']); store.pick(before); return; }
      if (rows) { const s = new Set(S.sel); S.sel = new Set(['']); store.pick(s); return; }
      if (extending) { const r = store.rangeTo(uid); S.anchor = anchor ?? uid; store.pick([...S.sel, ...r]); return; }
      S.anchor = uid;
      if (adding) { const s = new Set(S.sel); if (was) s.delete(uid); else s.add(uid); store.pick(s); return; }
      store.pick([uid], true);
      if (field && !touch) store.focus(field);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
    drag.cancel = () => up(null);
  };
  /** Only looking: a click opens the event's card. */
  const look = (m: MouseEvent) => {
    const uid = (m.target as Element).closest<HTMLElement>('tr[data-uid]')?.dataset.uid;
    if (editing.value || !uid) return;
    S.anchor = uid;
    store.pick(S.sel.has(uid) ? [] : [uid]);
  };
  return (
    <div class="cw-list" onClick={look} onPointerDown={down} onMouseDown={(e) => { if (!(e.target as Element).closest('button')) e.preventDefault(); }}>
      <div class="cw-quick">
        {QUICK.map(([q, t]) => {
          const on = S.query.includes(q);
          return <button type="button" key={q} class={cx(on && 'is-on')} aria-pressed={on} onClick={() => store.search(on ? S.query.replace(q, '').replace(/\s+/g, ' ').trim() || ' ' : `${S.query.trim()} ${q}`.trim())}>{t}</button>;
        })}
        {S.searching ? <small class="cw-dim" role="status">{S.searchYear ? `Searching back to ${S.searchYear}…` : 'Searching…'}</small>
          : S.searchGap && <small class="cw-warn">Older events couldn’t be searched. <button type="button" onClick={() => store.search(S.query)}>Try again</button></small>}
      </div>
      {l.length === 0 ? <p class="cw-none">{S.searching ? 'Searching…' : 'No events match.'}</p> : (
        <table>
          <thead>
            <tr>
              <th class="cw-c-check">
                <button type="button" aria-label="Select all" onClick={() => store.pick(n === l.length ? [] : l.map((e) => e.uid))}><Check state={n === l.length ? 'on' : n ? 'some' : ''} /></button>
              </th>
              <th class="cw-c-title">Title · {n && editing.value ? `${n} of ${l.length} selected` : plural(l.length, 'result')}</th><th>When</th><th>Location</th><th class="cw-c-len">Length</th><th class="cw-c-cal">Calendar</th>
            </tr>
          </thead>
          <tbody>
            {l.slice(0, MAX_ROWS).flatMap((o, i) => {
              const e = store.live(o);
              const past = store.isPast(o) && (i === 0 || !store.isPast(l[i - 1]!));
              return [past && <tr key="past" class="cw-past"><td colSpan={editing.value ? 6 : 5}>Past</td></tr>, (
                <tr key={e.uid} data-uid={e.uid} class={cx(S.sel.has(e.uid) && 'is-sel', e.draft && 'is-draft')}>
                  <td data-check><Check state={S.sel.has(e.uid) ? 'on' : ''} /></td>
                  <td><span data-field="title">{nameOf(e)}</span></td>
                  <td>{e.nd ? 'No date yet' : inStrip(e) ? `${dayText(e.day)}${e.days > 1 ? ` – ${dayText(e.day + e.days - 1)}` : ''}` : `${dayText(e.day)}, ${clock(e.start)}`}</td>
                  <td><span data-field="place" class={cx(!e.place && 'is-none')}>{e.place || 'None'}</span></td>
                  <td>{e.allday ? plural(e.days, 'day') : e.len ? length(e.len) : '–'}</td>
                  <td><i class="cw-dot" style={{ '--c': colourOf(e) }} />{store.calendarOf(e.cal)?.name ?? ''}</td>
                </tr>
              )];
            })}
          </tbody>
        </table>
      )}
      {l.length > MAX_ROWS && <p class="cw-none">The first {MAX_ROWS} are shown. Narrow the search to see the rest; “select all” takes all {l.length}.</p>}
    </div>
  );
}

function Check({ state }: { state: 'on' | 'some' | '' }) {
  return <span class={cx('cw-tickbox', state && `is-${state}`)}>{state === 'on' ? <Icon name="check" size={11} strokeWidth={3} /> : state === 'some' ? <Icon name="minus" size={11} strokeWidth={3} /> : null}</span>;
}
