/**
 * The week: seven days of 24 hours with an all-day row on top. Click, Ctrl, Shift or a drag over
 * empty space select; dragging moves; right-drag creates (or the two swapped, a setting). While a date field of one event is
 * being edited, the week is the date picker.
 *
 * Positions are set through `style` objects, which Preact writes from script (the CSP only
 * forbids style attributes in markup).
 */
import { signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cx } from '../../lib/cx';
import { colourOf, inkOn } from './colours';
import { createMenu, drag, eventMenu, menu, pointerLabel } from './Menu';
import {
  clock, dateOf, DAY_NAMES, dayText, editable, endDay, inStrip, length, minuteOf, nameOf, plural, shownLen, signed, tripOf, weekday, type Ev,
} from './model';
import * as store from './store';
import { editing, S, type Block } from './store';

export const HOUR = 46;
const pct = (n: number) => `${n * 100}%`;

interface Rect { day: number; from: number; to: number }
/** What a right-drag or a date pick covers so far. */
const ghost = signal<Rect[] | null>(null);
const stripGhost = signal<{ day: number; days: number } | null>(null);
const marquee = signal<{ left: number; top: number; width: number; height: number } | null>(null);
/** Where the pointer is while the week picks a date. */
const cursor = signal<{ day: number; minute: number } | null>(null);
/** Where N creates. */
export let pointer: { day: number; minute: number } | null = null;

interface Seg { e: Ev | null; b?: Block; leg?: string; full: number; day: number; start: number; len: number; first: boolean; last: boolean; col: number; cols: number }
const parts = (day: number, start: number, len: number): Array<{ day: number; start: number; len: number; first: boolean; last: boolean }> => {
  const out = [];
  const a0 = day * 1440 + start;
  const z = a0 + len;
  for (let a = a0; a < z;) {
    const d = Math.floor(a / 1440);
    const b = Math.min(z, (d + 1) * 1440);
    if (d >= S.week && d < S.week + 7) out.push({ day: d - S.week, start: a - d * 1440, len: b - a, first: a === a0, last: b === z });
    a = b;
  }
  return out;
};
const rects = (a: number, b: number): Rect[] => parts(Math.floor(a / 1440), a % 1440, b - a).map((p) => ({ day: p.day, from: p.start, to: p.start + p.len }));

function layout(evs: Ev[]): { segs: Seg[]; strips: Array<Seg & { side: 'l' | 'r' }> } {
  const seg = (e: Ev | null, day: number, start: number, len: number, o: Partial<Seg> = {}): Seg[] =>
    parts(day, start, len).map((p) => ({ e, full: len, col: 0, cols: 1, ...p, ...o }));
  const timed = evs.filter((e) => !inStrip(e) && endDay(e) >= S.week && e.day <= S.week + 7);
  const strips = timed.flatMap((e) => {
    const l = store.lookOf(e);
    return l === 'strip_l' || l === 'strip_r' ? seg(e, e.day, e.start, shownLen(e)).map((s) => ({ ...s, side: l === 'strip_l' ? 'l' as const : 'r' as const })) : [];
  });
  const segs = timed.filter((e) => !store.lookOf(e).startsWith('strip')).flatMap((e) => seg(e, e.day, e.start, shownLen(e)));

  if (S.prefs.travel_blocks !== false) {
    const owners = new Map([...S.events.values()].filter((e) => e.key).map((e) => [e.key!, e]));
    // As drawn: while it's dragged or typed into, that's a copy of the event.
    const drawn = new Map(timed.map((e) => [e.uid, e]));
    const now = new Set(S.blocks.map((b) => `${b.of} ${b.leg}`));
    for (const b of S.blocks) {
      let owner = owners.get(b.of);
      if (!owner) {
        // Its event just got a new name; the block follows it until it has been made anew.
        owner = store.formerly(b.of);
        if (owner && now.has(`${owner.key} ${b.leg}`)) continue;
      }
      if (!owner) { segs.push(...seg(null, b.day, b.start, b.len, { b, leg: b.leg })); continue; }
      const e = drawn.get(owner.uid);
      if (!e || e.mode === 'skip' || b.leg === 'buf') continue;
      const at = b.leg === 'ret' ? e.start + shownLen(e) : e.start - store.bufferOf(e) - b.len;
      segs.push(...seg(e, e.day, at, b.len, { b, leg: b.leg }));
    }
    // The buffer is known without waiting for its block, and changes while you drag it.
    if (S.travel?.enabled && S.travel.trip_buffer_block) {
      for (const e of timed) {
        const n = e.draft || e.mode === 'skip' || e.answer === 'no' || e.answer === 'none' ? 0 : store.bufferOf(e);
        if (n > 0) segs.push(...seg(e, e.day, e.start - n, n, { leg: 'buf' }));
      }
    }
  }

  // Overlapping ones share the width, in columns.
  for (let d = 0; d < 7; d++) {
    const day = segs.filter((s) => s.day === d).sort((a, b) => a.start - b.start || b.len - a.len);
    let group: Seg[] = [];
    let end = -1;
    const close = () => {
      const cols: number[] = [];
      for (const s of group) { let c = cols.findIndex((t) => t <= s.start); if (c < 0) c = cols.push(0) - 1; cols[c] = s.start + s.len; s.col = c; }
      for (const s of group) s.cols = cols.length;
    };
    for (const s of day) {
      if (s.start >= end) { close(); group = []; end = -1; }
      group.push(s);
      end = Math.max(end, s.start + s.len);
    }
    close();
  }
  return { segs, strips };
}

const colours = (e: Ev) => { const c = colourOf(e); return { '--c': c, '--on-c': inkOn(c) }; };

// ---- How long a title is, without asking the page to lay itself out -------------------------
const widths = new Map<string, number>();
let pen: CanvasRenderingContext2D | null = null;
function textWidth(t: string): number {
  let w = widths.get(t);
  if (w === undefined) {
    if (!pen) { pen = document.createElement('canvas').getContext('2d')!; pen.font = `600 13.4px ${getComputedStyle(document.body).fontFamily}`; }
    if (widths.size > 3000) widths.clear();
    widths.set(t, w = pen.measureText(t).width);
  }
  return w;
}
/** Measured again once the page's own font is there. */
if (typeof document !== 'undefined') void document.fonts?.ready.then(() => { pen = null; widths.clear(); store.bump(); });

function Box({ s, strips, day }: { s: Seg; day: number; strips: Array<Seg & { side: 'l' | 'r' }> }) {
  store.tick.value;
  const e = s.e;
  const near = (side: 'l' | 'r') => (strips.some((y) => y.day === s.day && y.side === side && y.start < s.start + s.len && y.start + y.len > s.start) ? 12 : 0);
  const [il, ir] = [s.col === 0 ? near('l') : 0, s.col === s.cols - 1 ? near('r') : 0];
  const h = (s.len / 60) * HOUR - 2;
  const at: Record<string, string> = {
    top: `${(s.start / 60) * HOUR + 1}px`, height: `${Math.max(h, s.leg ? 2 : 13)}px`,
    left: `calc(${pct((s.day + s.col / s.cols) / 7)} + ${2 + il}px)`, width: `calc(${pct(1 / 7 / s.cols)} - ${5 + il + ir}px)`,
  };
  if (s.leg || !e) {
    const buf = s.leg === 'buf' && e;
    return (
      <div class={cx('cw-ev is-block', buf && 'is-buffer', !e && 'is-lone')} style={at} data-buffer={buf ? e.uid : undefined}
        title={buf ? `Be early: ${length(s.full)}${editing.value ? '. Drag to change.' : ''}` : `${s.b?.title ?? 'Travel'}, ${length(s.full)}`}>
        {h > 14 && <span>{buf ? 'Buffer ' : ''}{length(s.full)}</span>}
      </div>
    );
  }
  const trip = tripOf(e);
  const look = store.lookOf(e);
  const tip = s.first && editing.value ? store.tip(e) : null;
  const room = day / s.cols - 19 - il - ir;
  // A name too long for its line is a little smaller, and takes a second line where there's room for one.
  const long = day > 0 && textWidth(nameOf(e)) > room;
  const wrap = long && h >= 53 + (e.place && !e.draft ? 15 : 0) && nameOf(e).split(' ').every((w) => textWidth(w) < room);
  const hasTravel = S.blocks.some((b) => b.of === e.key);
  return (
    <div data-uid={e.uid} style={{ ...at, ...colours(e) }}
      class={cx('cw-ev', S.sel.has(e.uid) && 'is-sel', e.draft && 'is-draft', e.draft && !e.len && !e.gl && 'is-open', ((e.answer !== null && e.answer !== 'yes') || e.sent) && 'is-invited',
        look !== 'full' && `is-${look}`, (trip || hasTravel) && 'is-travel', h < 34 && 'is-short', h < 18 && 'is-tiny', long && 'is-long', wrap && 'is-wrapped', !e.busy && 'is-free', S.pulse.has(e.uid) && 'is-pulse')}>
      <span class="cw-ev-t" data-field={trip ? 'to' : 'title'}>{nameOf(e)}</span>
      {e.place && !e.draft && <span class="cw-ev-p" data-field={trip ? 'from' : 'place'}>{e.place}</span>}
      {h > 50 && <span class="cw-ev-w">{e.nt && !e.gt ? '?' : clock(e.start)}–{e.len || e.gl ? clock((e.start + shownLen(e)) % 1440) : '?'}</span>}
      {tip && <b class="cw-q" title={tip.title}>?</b>}
      {editing.value && editable(e) && s.first && !(e.draft && (e.nt || !(e.len || e.gl))) && <i class="cw-grip is-start" />}
      {editing.value && editable(e) && s.last && <i class="cw-grip" />}
    </div>
  );
}

/** The day clicked in the small calendar. */
function Mark() {
  store.tick.value;
  return S.mark !== null && S.mark >= S.week && S.mark < S.week + 7 ? <i class="cw-mark" style={{ left: pct((S.mark - S.week) / 7), width: pct(1 / 7) }} /> : null;
}

function Strip({ evs }: { evs: Ev[] }) {
  store.tick.value;
  const pairs = S.prefs.travel_blocks === false || !editing.value ? [] : store.around().pairs.filter(([a, b]) => store.tip(a)?.pair && b.day >= store.today());
  const items = [
    ...evs.filter(inStrip).map((e) => ({ day: e.day, days: e.allday ? e.days : 1, e, pair: null as [Ev, Ev] | null })),
    ...pairs.map((p) => ({ day: p[0].day, days: p[1].day - p[0].day + 1, e: p[0], pair: p })),
  ].filter((b) => b.day < S.week + 7 && b.day + b.days > S.week).sort((a, b) => a.day - b.day || b.days - a.days);
  const lanes: number[] = [];
  const g = stripGhost.value;
  const bands = items.map((b) => {
    const from = Math.max(0, b.day - S.week);
    const to = Math.min(7, b.day + b.days - S.week);
    let l = lanes.findIndex((x) => x <= from);
    if (l < 0) l = lanes.push(0) - 1;
    lanes[l] = to;
    const e = b.e;
    const at = { top: `${l * 24 + 2}px`, left: `calc(${pct(from / 7)} + 2px)`, width: `calc(${pct((to - from) / 7)} - 5px)` };
    if (b.pair) {
      return (
        <div key={`p${e.uid}`} class="cw-band is-guess" data-uid={e.uid} data-tip="1" style={at} title={store.tip(e)?.title}>
          <span>Away in {tripOf(e)!.to}?</span>
        </div>
      );
    }
    const tip = editing.value ? store.tip(e) : null;
    return (
      <div key={e.uid} data-uid={e.uid} style={{ ...at, ...colours(e) }}
        class={cx('cw-band', S.sel.has(e.uid) && 'is-sel', e.draft && 'is-draft', e.answer !== null && e.answer !== 'yes' && 'is-invited', store.lookOf(e) !== 'full' && `is-${store.lookOf(e)}`, S.pulse.has(e.uid) && 'is-pulse')}>
        <span>{nameOf(e)}{e.nt && !e.allday ? ', no time yet' : ''}</span>
        {tip && <b class="cw-q" title={tip.title}>?</b>}
      </div>
    );
  });
  return (
    <div class="cw-strip" style={{ height: `${Math.max(1, lanes.length) * 24 + 4}px` }}>
      <Mark />
      {bands}
      {g && <i class="cw-ghost" style={{ top: '2px', height: '21px', left: pct((g.day - S.week) / 7), width: pct(g.days / 7) }} />}
    </div>
  );
}

function Overlay() {
  const m = marquee.value;
  const c = cursor.value;
  return (
    <>
      {ghost.value?.map((r) => <i key={`${r.day}`} class="cw-ghost" style={{ top: `${(r.from / 60) * HOUR}px`, height: `${((r.to - r.from) / 60) * HOUR}px`, left: pct(r.day / 7), width: pct(1 / 7) }} />)}
      {c && !ghost.value && <i class="cw-cursor" style={{ top: `${(c.minute / 60) * HOUR}px`, left: pct((c.day - S.week) / 7), width: pct(1 / 7) }} />}
      {m && <i class="cw-marquee" style={{ left: `${m.left}px`, top: `${m.top}px`, width: `${m.width}px`, height: `${m.height}px` }} />}
    </>
  );
}

export function Week() {
  store.tick.value;
  const box = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { box.current!.scrollTop = HOUR * 7.6; }, []);

  const [dayWidth, setDayWidth] = useState(0);
  useLayoutEffect(() => {
    const measure = () => setDayWidth((grid.current?.clientWidth ?? 0) / 7);
    const o = new ResizeObserver(measure);
    measure();
    o.observe(grid.current!);
    return () => o.disconnect();
  }, []);

  const evs = store.all().map(store.live).filter((e) => store.lookOf(e) !== 'hidden' || S.sel.has(e.uid));
  const { segs, strips } = layout(evs);
  const picking = store.pickingDate();
  const now = Date.now();
  const today = store.today();

  /** The spot under the pointer: `minute` rounded down to 15 (drags), `near` to the nearest 15 (clicks). */
  const at = (m: { clientX: number; clientY: number }) => {
    const g = grid.current!.getBoundingClientRect();
    const y = ((m.clientY - g.top) / HOUR) * 4;
    const keep = (n: number) => Math.max(0, Math.min(1425, n * 15));
    return { day: S.week + Math.max(0, Math.min(6, Math.floor(((m.clientX - g.left) / g.width) * 7))), minute: keep(Math.floor(y)), near: keep(Math.round(y)) };
  };
  /** Follows a drag until the button is up; `up(null)` when Esc cancels it or the browser takes it away. */
  const follow = (move: (m: PointerEvent) => void, up: (m: PointerEvent | null) => void) => {
    const end = (m: PointerEvent | null) => {
      drag.cancel = null;
      removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
      pointerLabel.value = null; ghost.value = null; stripGhost.value = null; marquee.value = null;
      up(m?.type === 'pointercancel' ? null : m);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
    drag.cancel = () => end(null);
  };
  const label = (m: PointerEvent, main: string, sub = '') => { pointerLabel.value = { x: m.clientX, y: m.clientY, main, sub }; };
  const far = (a: PointerEvent, m: PointerEvent, n: number) => Math.hypot(m.clientX - a.clientX, m.clientY - a.clientY) >= n;

  /** Drags out a span: in the grid from minute to minute, in the all-day row from day to day. */
  const span = (a: PointerEvent, strip: boolean, done: (r: { day: number; start: number; len: number; days: number } | null, up: PointerEvent) => void) => {
    const s = at(a);
    let r: { day: number; start: number; len: number; days: number } | null = null;
    follow((m) => {
      if (!r && !far(a, m, 6)) return;
      const c = at(m);
      if (strip) {
        const day = Math.min(s.day, c.day);
        const days = Math.abs(c.day - s.day) + 1;
        r = { day, start: 0, len: 0, days };
        stripGhost.value = { day, days };
        label(m, plural(days, 'day'), `${dayText(day)}${days > 1 ? ` – ${dayText(day + days - 1)}` : ''}`);
      } else {
        const [A, B] = [s.day * 1440 + s.minute, c.day * 1440 + c.minute];
        const [x, y] = [Math.min(A, B), Math.max(A, B) + 15];
        r = { day: Math.floor(x / 1440), start: x % 1440, len: y - x, days: 1 };
        ghost.value = rects(x, y);
        label(m, `${clock(x % 1440)}–${clock(y % 1440)}`, length(y - x));
      }
    }, (m) => { if (m) done(r, m); });
  };

  /** Selects what the frame from `a` to `m` touches, on top of `base`. */
  const lasso = (a: PointerEvent, m: PointerEvent, base: Set<string>) => {
    const g = grid.current!.getBoundingClientRect();
    const [l, t, r, b] = [Math.min(a.clientX, m.clientX), Math.min(a.clientY, m.clientY), Math.max(a.clientX, m.clientX), Math.max(a.clientY, m.clientY)];
    marquee.value = { left: l - g.left, top: t - g.top, width: r - l, height: b - t };
    S.sel = new Set(base);
    for (const n of grid.current!.querySelectorAll<HTMLElement>('.cw-ev[data-uid]')) {
      const c = n.getBoundingClientRect();
      if (c.left < r && c.right > l && c.top < b && c.bottom > t) S.sel.add(n.dataset.uid!);
    }
    store.bump();
  };
  /** The frame is done, or was cancelled: then what was selected before is again. */
  const lassoed = (before: Set<string> | null) => { const s = before ?? new Set(S.sel); S.sel = new Set(['']); store.pick(s); };

  const create = (r: { day: number; start: number; len: number; days: number }, strip: boolean) => {
    if (strip) store.newEvent(r.day, 0, 0, { allday: true, days: r.days }); else store.newEvent(r.day, r.start, r.len);
  };
  const rightDown = (a: PointerEvent, el: HTMLElement) => {
    const uid = el.closest<HTMLElement>('[data-uid]')?.dataset.uid;
    const strip = !!el.closest('.cw-strip');
    if (!strip && !el.closest('.cw-grid')) return;
    store.save();
    const s = at(a);
    const click = (m: PointerEvent) => { if (uid) eventMenu(m, uid); else createMenu(m, s.day, strip ? null : s.near); };
    if (!S.prefs.swap_drag) { span(a, strip, (r, m) => { if (r) create(r, strip); else click(m); }); return; }
    const before = new Set(S.sel);
    const base = new Set(a.ctrlKey || a.metaKey || a.shiftKey ? S.sel : []);
    let on = false;
    follow((m) => { if (on || far(a, m, 6)) { on = true; lasso(a, m, base); } }, (m) => { if (on) lassoed(m ? null : before); else if (m) click(m); });
  };

  /** A date field is open: a click fills in that end, a drag both. */
  const pickDate = (a: PointerEvent, e: Ev, strip: boolean) => {
    const f = S.field!;
    const ends = f === 'end' || f === 'eday' || f === 'dend';
    const s = at(a);
    const finish = () => { if (e.uid === S.making || e.draft) store.nextMissing(); else store.focus(f); };
    span(a, strip, (r) => {
      S.live = null;
      if (e.allday) {
        const day = s.day;
        if (r) store.commit('Dates changed', [e], () => ({ day: r.day, days: r.days, nd: false, nu: false }));
        else if (!ends) store.commit('Date changed', [e], () => ({ day, nd: false }));
        else if (day >= e.day) store.commit('End date changed', [e], () => ({ days: day - e.day + 1, nu: false }));
      } else if (strip) {
        store.commit('Date changed', [e], () => ({ day: r?.day ?? s.day, nd: false }));
      } else if (r) store.commit(`Time: ${clock(r.start)}–${clock((r.start + r.len) % 1440)}`, [e], () => ({ day: r.day, start: r.start, len: r.len, nd: false, nt: false }));
      else if (!ends) store.commit(`Start: ${dayText(s.day)}, ${clock(s.near)}`, [e], () => ({ day: s.day, start: s.near, nd: false, nt: false }));
      else {
        const len = s.day * 1440 + s.near - e.day * 1440 - e.start;
        if (len >= 5) store.commit(`End: ${clock(s.near)}`, [e], () => ({ len }));
      }
      finish();
    });
  };

  const dragBuffer = (a: PointerEvent, uid: string) => {
    store.save();
    const e = S.events.get(uid)!;
    const from = store.bufferOf(e);
    let n = from;
    follow((m) => {
      n = Math.max(0, Math.min(600, from - Math.round(((m.clientY - a.clientY) / HOUR) * 12) * 5));
      S.live = { drag: true, uids: new Set([uid]), fn: () => ({ buffer: n }) };
      label(m, n ? `Be early: ${length(n)}` : 'No buffer');
      store.bump();
    }, (m) => { S.live = null; store.pick([uid]); if (m && n !== from) store.setBuffer(n); });
  };

  const down = (a: PointerEvent) => {
    const el = a.target as HTMLElement;
    menu.value = null;
    if (!editing.value) {
      // Only looking: a click shows the event, the right button its menu; everything else is left to the browser.
      if (el.closest('button')) return;
      const uid = el.closest<HTMLElement>('[data-uid]')?.dataset.uid;
      if (a.button === 2 && a.pointerType !== 'touch') {
        const s = at(a);
        const strip = !!el.closest('.cw-strip');
        if (strip || el.closest('.cw-grid')) follow(() => {}, (m) => { if (!m || far(a, m, 8)) return; if (uid) eventMenu(m, uid); else createMenu(m, s.day, strip ? null : s.near); });
        return;
      }
      if (a.button) return;
      follow(() => {}, (m) => { if (m && !menu.value && !far(a, m, 8)) { S.anchor = uid ?? null; store.pick(uid && !S.sel.has(uid) ? [uid] : []); } });
      return;
    }
    if (a.button === 2 && a.pointerType !== 'touch') { rightDown(a, el); return; }
    if (a.button || el.closest('button')) return;
    const target = el.closest<HTMLElement>('[data-uid]');
    const uid = target?.dataset.uid;
    const strip = !!el.closest('.cw-strip');
    if (!target && !strip && !el.closest('.cw-grid')) return;
    const touch = a.pointerType === 'touch';

    // On an unfinished event the whole week picks; on others a click on an event still selects it.
    if (picking && uid !== picking.uid && (!uid || picking.draft)) { pickDate(a, picking, strip); return; }
    const buffer = el.closest<HTMLElement>('[data-buffer]')?.dataset.buffer;
    if (buffer && !touch) { dragBuffer(a, buffer); return; }

    const adding = a.ctrlKey || a.metaKey;
    const extending = a.shiftKey;
    const field = el.closest<HTMLElement>('[data-field]')?.dataset.field as store.Field | undefined;
    const grip: store.Edge = !el.classList.contains('cw-grip') ? null : el.classList.contains('is-start') ? 'start' : 'end';
    if (S.prefs.swap_drag && !target && !adding && !extending && !touch) {
      store.save();
      span(a, strip, (r) => { if (r) create(r, strip); else store.pick([]); });
      return;
    }
    const asks = !!el.closest('.cw-q, [data-tip]');
    const was = !!uid && S.sel.has(uid);
    const before = new Set(S.sel);
    const base = new Set(adding || extending ? S.sel : []);
    const keepField = S.field;
    const anchor = S.anchor;
    let mode: '' | 'drag' | 'marquee' = '';
    let drop: (() => void) | null = null;
    if (!touch) store.save();

    follow((m) => {
      if (touch) return;
      if (!mode) {
        if (!far(a, m, 5)) return;
        mode = uid && !adding && !extending && !asks ? 'drag' : 'marquee';
        if (mode === 'drag' && !was) { S.anchor = uid!; store.pick([uid!]); }
      }
      if (mode === 'marquee') { lasso(a, m, base); return; }
      const o = S.events.get(uid!)!;
      const es = store.dragTargets();
      if (!es.length) return;
      // A draft without a time can be dropped onto the hours.
      if (es.length === 1 && o.draft && o.nt && !o.gt && !o.allday && document.elementFromPoint(m.clientX, m.clientY)?.closest('.cw-grid') && !grid.current!.previousElementSibling?.contains(document.elementFromPoint(m.clientX, m.clientY))) {
        const c = at(m);
        S.live = { drag: true, uids: new Set([o.uid]), fn: () => ({ day: c.day, start: c.near, nt: false, nd: false }) };
        drop = () => store.commit(`Start: ${dayText(c.day)}, ${clock(c.near)}`, [o], () => ({ day: c.day, start: c.near, nt: false, nd: false }));
        label(m, clock(c.near), dayText(c.day));
        store.bump();
        return;
      }
      const w = grid.current!.getBoundingClientRect().width / 7;
      const dm = Math.round(((m.clientY - a.clientY) / HOUR) * 4) * 15;
      const dd = grip ? 0 : Math.round((m.clientX - a.clientX) / w);
      const dy = inStrip(o) ? 0 : dm;
      const fn = grip === 'start' ? (e: Ev) => store.startMoved(e, dy) : grip ? (e: Ev) => store.resized(e, dy) : (e: Ev) => store.moved(e, dy, dd);
      const n = { ...o, ...fn(o) };
      label(m, grip ? signed(n.len ? n.len - shownLen(o) : 0, length) || 'No change' : [signed(dd, (x) => plural(x, 'day')), signed(dy, length)].filter(Boolean).join(', ') || 'No change',
        grip ? length(shownLen(n)) : store.newDay(o.day, n.day));
      S.live = { drag: true, uids: new Set(es.map((e) => e.uid)), fn: dy || dd ? fn : () => ({}) };
      drop = dy || dd ? () => store.commitDrag(es, dy, dd, grip) : null;
      store.bump();
    }, (m) => {
      if (S.live?.drag) S.live = null;
      if (!m) { if (mode === 'marquee') lassoed(before); else store.bump(); return; }
      if (mode === 'marquee') { lassoed(null); return; }
      if (mode === 'drag') { if (drop) drop(); else store.bump(); return; }
      if (!uid) { if (!adding && !extending) store.pick([]); return; }
      if (picking?.draft && uid === picking.uid && (picking.nd || picking.nt)) {
        // Clicking the greyed suggestion itself takes it as it's shown.
        const e = picking;
        store.commit(`Start: ${dayText(e.day)}${e.gt ? `, ${clock(e.start)}` : ''}`, [e], () => ({ nd: false, ...(e.gt ? { nt: false } : {}), ...(e.gl && !e.len ? { len: e.gl } : {}) }));
        store.nextMissing();
        return;
      }
      if (adding) { const s = new Set(S.sel); if (was) s.delete(uid); else s.add(uid); S.anchor = uid; store.pick(s); return; }
      if (extending) { const l = store.rangeTo(uid); S.anchor = anchor ?? uid; store.pick([...S.sel, ...l]); return; }
      S.anchor = uid;
      store.pick([uid], true);
      if (asks) { S.showTip = true; S.field = null; store.bump(); return; }
      if (field && !touch) store.focus(field);
      else if (keepField && !touch) store.focus(keepField);
    });
  };

  const hover = (m: PointerEvent) => {
    const el = m.target as HTMLElement;
    const c = el.closest('.cw-grid') ? at(m) : null;
    pointer = c && { day: c.day, minute: c.near };
    const uid = el.closest<HTMLElement>('[data-uid]')?.dataset.uid;
    const on = picking && c && !m.buttons && (picking.draft ? uid !== picking.uid : !uid);
    if (on && !picking.allday) {
      cursor.value = { day: c.day, minute: c.near };
      label(m, clock(c.near), dayText(c.day));
    } else if (cursor.value) { cursor.value = null; if (!m.buttons) pointerLabel.value = null; }
  };
  useEffect(() => { if (!picking && cursor.value) { cursor.value = null; pointerLabel.value = null; } });
  useEffect(() => () => { cursor.value = null; pointerLabel.value = null; pointer = null; }, []);

  const flash = S.flash && S.events.get(S.anchor ?? '');
  return (
    <div class={cx('cw-view', S.onlyTravel && 'is-only-travel', picking && 'is-picking')} ref={box}
      onPointerDown={down} onPointerMove={hover} onPointerLeave={() => { pointer = null; if (cursor.value) { cursor.value = null; pointerLabel.value = null; } }}
      onMouseDown={(e) => { if (!(e.target as Element).closest('button')) e.preventDefault(); }}
      onContextMenu={(e) => {
        // A long press on a touch screen; the mouse's right button is handled on pointer up.
        if ((e as unknown as PointerEvent).pointerType !== 'touch') return;
        const el = e.target as HTMLElement;
        const uid = el.closest<HTMLElement>('[data-uid]')?.dataset.uid;
        const s = at(e);
        if (uid) eventMenu(e, uid); else if (el.closest('.cw-grid, .cw-strip')) createMenu(e, s.day, el.closest('.cw-strip') ? null : s.near);
      }}>
      <div class="cw-week">
        <div class="cw-sticky">
          <div class="cw-days">
            <span />
            {DAY_NAMES.map((n, i) => {
              const day = S.week + i;
              return (
                <button type="button" key={day} class={cx(day === today && 'is-today', day === S.mark && 'is-marked')} title={picking ? `Pick ${dayText(day)}` : editing.value ? 'Select and highlight this day' : 'Highlight this day'}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    if (picking) {
                      const f = S.field === 'end' || S.field === 'eday' ? 'eday' : S.field === 'dend' ? 'dend' : 'day';
                      store.typing(f, dayText(day)); store.save();
                      if (picking.draft) store.nextMissing();
                      return;
                    }
                    if (!editing.value) { store.toggleMark(day); return; }
                    const more = e.ctrlKey || e.shiftKey;
                    const l = store.shown().filter((x) => x.day === day).map((x) => x.uid);
                    // The second click undoes the first, as long as nothing else was picked since.
                    const again = S.mark === day && S.sel.size === l.length && l.every((u) => S.sel.has(u));
                    if (!more) S.mark = again ? null : day;
                    store.pick(more ? [...S.sel, ...l] : again ? [] : l);
                    store.bump();
                  }}>
                  {n} <b>{dateOf(day).getUTCDate()}</b>
                </button>
              );
            })}
          </div>
          <Strip evs={evs} />
        </div>
        <div class="cw-grid" ref={grid}>
          {Array.from({ length: 23 }, (_, i) => <span key={i} class="cw-hour" style={{ top: `${(i + 1) * HOUR}px` }}>{clock((i + 1) * 60)}</span>)}
          {DAY_NAMES.map((n, i) => <i key={n} class="cw-col" style={{ left: pct(i / 7) }} />)}
          <Mark />
          {segs.map((s) => <Box key={`${s.e?.uid ?? `${s.b!.of}${s.b!.start}`}${s.leg ?? ''}${s.day}`} s={s} strips={strips} day={dayWidth} />)}
          {strips.map((s) => (
            <div key={`${s.e!.uid}${s.day}s`} class={cx('cw-ev is-strip', S.sel.has(s.e!.uid) && 'is-sel')} data-uid={s.e!.uid} title={`${nameOf(s.e!)}, ${clock(s.e!.start)}`}
              style={{ ...colours(s.e!), top: `${(s.start / 60) * HOUR + 1}px`, height: `${Math.max((s.len / 60) * HOUR - 2, 13)}px`, left: `calc(${pct((s.day + (s.side === 'r' ? 1 : 0)) / 7)} ${s.side === 'r' ? '- 11px' : '+ 2px'})` }} />
          ))}
          {S.live?.drag && [...S.live.uids].flatMap((u) => { const o = S.events.get(u)!; return inStrip(o) ? [] : parts(o.day, o.start, shownLen(o)).map((p) => <i key={`g${u}${p.day}`} class="cw-was" style={{ top: `${(p.start / 60) * HOUR + 1}px`, height: `${(p.len / 60) * HOUR - 2}px`, left: `calc(${pct(p.day / 7)} + 2px)`, width: `calc(${pct(1 / 7)} - 5px)` }} />); })}
          {flash && !inStrip(flash) && flash.day >= S.week && flash.day < S.week + 7 && (
            <div class="cw-pill cw-flash" style={{ top: `${Math.max(2, (flash.start / 60) * HOUR - (S.flash!.day ? 46 : 30))}px`, left: `calc(${pct(weekday(flash.day) / 7)} + 4px)` }}>{S.flash!.text}{S.flash!.day && <small>{S.flash!.day}</small>}</div>
          )}
          {today >= S.week && today < S.week + 7 && <i class="cw-now" style={{ top: `${(minuteOf(now) / 60) * HOUR}px`, left: pct((today - S.week) / 7), width: pct(1 / 7) }} />}
          <Overlay />
        </div>
      </div>
    </div>
  );
}
