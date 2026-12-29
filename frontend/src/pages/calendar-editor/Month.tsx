/** The month, for an overview: what lasts days as bands, the rest as lines. Only for looking; a day opens its week. */
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cx } from '../../lib/cx';
import { colourOf, inkOn } from './colours';
import { clock, dateOf, DAY_NAMES, dayText, endDay, inStrip, isAway, monthOf, nameOf, plural, shortDate, tripOf, type Ev } from './model';
import { createMenu, eventMenu } from './Menu';
import * as store from './store';
import { S } from './store';

const TOP = 27;
const LINE = 20;
const left = (d: number, inset = 3) => `calc(${(d / 7) * 100}% + ${inset}px)`;
const wide = (n: number) => `calc(${(n / 7) * 100}% - 6px)`;
/** Over whole days, or a day and more: drawn as a band. */
const long = (e: Ev) => inStrip(e) || e.len >= 1440;

function WeekRow({ monday, evs, lines }: { monday: number; evs: Ev[]; lines: number }) {
  const today = store.today();
  const lanes: number[][] = DAY_NAMES.map(() => []); // which lines each day has taken
  const placed = evs
    .filter((e) => (long(e) ? endDay(e) > monday && e.day < monday + 7 : e.day >= monday && e.day < monday + 7))
    .sort((a, b) => Number(long(b)) - Number(long(a)) || a.day - b.day || (long(a) ? endDay(b) - endDay(a) : a.start - b.start))
    .map((e) => {
      const from = Math.max(0, e.day - monday);
      const to = long(e) ? Math.min(7, endDay(e) - monday) : from + 1;
      const days = lanes.slice(from, to);
      let lane = 0;
      while (days.some((d) => d.includes(lane))) lane++;
      for (const d of days) d.push(lane);
      return { e, from, to, lane };
    });
  // Where a day has more than fits, its last line says how many. A band that doesn't fit counts on every day it covers.
  const full = lanes.map((d) => Math.max(-1, ...d) >= lines);
  const fits = (p: { from: number; to: number; lane: number }) => p.lane < (full.slice(p.from, p.to).some(Boolean) ? lines - 1 : lines);
  const hidden = full.map((_, d) => placed.filter((p) => !fits(p) && p.from <= d && p.to > d).length);
  return (
    <div class="cw-wk">
      {DAY_NAMES.map((n, i) => {
        const d = monday + i;
        const date = dateOf(d).getUTCDate();
        return (
          <button type="button" key={n} data-day={d} class={cx('cw-md', monthOf(d) !== S.month && 'is-out', d === today && 'is-today')} style={{ left: `${(i / 7) * 100}%` }} aria-label={`Open the week of ${dayText(d)}`} onClick={() => store.markDay(d)}>
            <b>{date === 1 ? shortDate(d) : date}</b>
          </button>
        );
      })}
      {placed.filter(fits).map(({ e, from, to, lane }) => {
        const c = colourOf(e);
        const look = store.lookOf(e);
        return (
          <div key={e.uid} data-uid={e.uid} title={nameOf(e)} style={{ '--c': c, '--on-c': inkOn(c), top: `${TOP + lane * LINE}px`, left: left(from), width: wide(to - from) }}
            class={cx('cw-mi', long(e) && 'is-band', S.sel.has(e.uid) && 'is-sel', e.draft && 'is-draft', e.answer !== null && e.answer !== 'yes' && 'is-invited',
              look !== 'full' && look !== 'striped' && `is-${look}`, (tripOf(e) || isAway(e) || S.blocks.some((b) => b.of === e.key)) && 'is-travel')}>
            {!long(e) && <><i class="cw-dot" /><small>{clock(e.start)}</small></>}<span>{nameOf(e)}</span>
          </div>
        );
      })}
      {hidden.map((n, i) => n > 0 && (
        <button type="button" key={i} data-day={monday + i} class="cw-more" style={{ top: `${TOP + (lines - 1) * LINE}px`, left: left(i), width: wide(1) }} title={`${plural(n, 'more event')}: open the week`} onClick={() => store.markDay(monday + i)}>+{n}</button>
      ))}
    </div>
  );
}

export function Month() {
  store.tick.value;
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const o = new ResizeObserver(() => setHeight(box.current?.clientHeight ?? 0));
    setHeight(box.current!.clientHeight);
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  const [from, to] = store.daysShown();
  const weeks = (to - from) / 7;
  const evs = store.shown().filter((e) => !e.nd);
  const lines = Math.max(1, Math.floor((height / weeks - TOP) / LINE));
  const click = (m: MouseEvent) => {
    const el = m.target as Element;
    if (el.closest('button')) return;
    const uid = el.closest<HTMLElement>('[data-uid]')?.dataset.uid;
    S.anchor = uid ?? null;
    store.pick(uid && !S.sel.has(uid) ? [uid] : []);
  };
  const context = (m: MouseEvent) => {
    const el = m.target as Element;
    const uid = el.closest<HTMLElement>('[data-uid]')?.dataset.uid;
    const day = el.closest<HTMLElement>('[data-day]')?.dataset.day;
    if (uid) eventMenu(m, uid); else if (day) createMenu(m, Number(day), null);
  };
  return (
    <div class={cx('cw-month', S.onlyTravel && 'is-only-travel')} onClick={click} onContextMenu={context}>
      <div class="cw-month-names">{DAY_NAMES.map((n) => <span key={n}>{n}</span>)}</div>
      <div class="cw-weeks" ref={box}>
        {height > 0 && Array.from({ length: weeks }, (_, i) => <WeekRow key={from + i * 7} monday={from + i * 7} evs={evs} lines={lines} />)}
      </div>
    </div>
  );
}
