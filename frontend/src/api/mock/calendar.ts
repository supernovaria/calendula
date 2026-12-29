/**
 * The mock's calendar page (/calendar/…): made-up events around today, edits, undo, drafts.
 * Same shapes as backend/src/calendar/routes.ts; whole-series edits change the loaded weeks.
 */
import type * as T from '../types';

type Res = { status: number; body: unknown };
type On = (method: string, pattern: string, h: (p: Record<string, string>, body: any, q: URLSearchParams) => Res) => void;
interface Change { id: string; before: T.CalEvent | null; after: T.CalEvent | null }
const DAY = 86_400_000;

export function mockCalendar(on: On, now: () => number): void {
  const ok = (body: unknown): Res => ({ status: 200, body });
  const missing: Res = { status: 404, body: { error: { code: 'not_found' } } };
  const d = new Date(now());
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  const at = (day: number, h: number) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + day, 0, h * 60).getTime();
  const date = (day: number) => new Date(at(day, 12)).toISOString().slice(0, 10);
  const events = new Map<string, T.CalEvent>();
  const history: Array<{ entry: T.CalEntry; changes: Change[] }> = [];
  const drafts = new Map<string, unknown>();
  let prefs: T.CalPrefs = {};
  let n = 0;
  const blank: Omit<T.CalEvent, 'cal' | 'id' | 'title'> = {
    etag: null, place: '', note: '', start_ms: null, end_ms: null, start_date: null, end_date: null, series: null, color: null, reminders: null, busy: true,
    answer: null, guests: 0, locked: false, read_only: false, link: null, block: null,
  };
  const add = (e: Partial<T.CalEvent> & { cal: string; title: string }): T.CalEvent => {
    const id = e.id ?? `ev${++n}`;
    const full: T.CalEvent = { ...blank, key: `key-${id}`, travel: { mode: 'auto', buffer: null, quiet: false }, ...e, id };
    events.set(id, full);
    return full;
  };
  const timed = (cal: string, title: string, day: number, h: number, hours: number, o: Partial<T.CalEvent> = {}) => {
    const e = add({ cal, title, start_ms: at(day, h), end_ms: at(day, h + hours), ...o });
    if (e.place && e.answer !== 'no' && e.start_ms! > now()) {
      for (const [leg, s] of [['out', e.start_ms! - 25 * 60_000], ['ret', e.end_ms!]] as const) {
        add({ cal: 'travel', title: `🚋 ${title}`, start_ms: s, end_ms: s + 25 * 60_000, block: { of: e.key!, leg }, id: `${e.id}-${leg}` });
      }
    }
  };
  const invite = (answer: T.CalAnswer) => ({ answer, locked: true, guests: 1 });
  for (let w = -1; w < 5; w++) {
    for (const x of [0, 2, 4]) timed('primary', 'Work block', w * 7 + x, 10, 2.5, { series: 'work' });
    timed('garden', 'Water the herbs', w * 7 + 1, 8, 0.5, { series: 'herbs' });
    timed('garden', 'Weeding', w * 7 + 5, 11, 1.5, { place: 'Community garden' });
    timed('primary', 'Choir rehearsal', w * 7 + 2, 19, 2, { series: 'choir', place: 'Old town hall' });
    timed('primary', 'Quiz night', w * 7 + 3, 20, 2, invite(w % 2 ? 'maybe' : 'no'));
    timed('primary', 'Picnic', w * 7 + 6, 13, 3, { place: 'Tempelhofer Feld', guests: 2 });
  }
  timed('primary', '🚆 Berlin Hbf → Hamburg Hbf', 11, 13, 2, { place: 'Berlin Hbf' });
  timed('primary', '🚆 Hamburg Hbf → Berlin Hbf', 14, 15, 2, { place: 'Hamburg Hbf' });
  add({ cal: 'primary', title: 'Seed swap weekend', start_date: date(5), end_date: date(7) });

  const calendars = (): T.CalCalendar[] => [
    { id: 'primary', name: 'Personal', primary: true, color: '#3f6fc4', writable: true, own: false, reminders: [{ method: 'popup', minutes: 30 }], shown: true },
    { id: 'garden', name: 'Garden', primary: false, color: '#2f8268', writable: true, own: false, reminders: [], shown: true },
    { id: 'travel', name: 'Travel (🤖)', primary: false, color: '#8a8a92', writable: true, own: true, reminders: [], shown: true },
  ].map((c) => ({ ...c, shown: !prefs.hidden_calendars?.includes(c.id) }));

  on('GET', '/calendar/range', (_p, _b, q) => {
    const [from, to] = [Number(q.get('from')), Number(q.get('to'))];
    const shown = new Set(calendars().filter((c) => c.shown).map((c) => c.id));
    const inside = (e: T.CalEvent) => shown.has(e.cal) && (e.start_ms ?? Date.parse(e.start_date!)) < to && (e.end_ms ?? Date.parse(e.end_date!)) > from;
    return ok({ events: [...events.values()].filter(inside), errors: [], sender: true, calendars: calendars() } satisfies T.CalRange);
  });

  const write = (e: T.CalEvent, f: T.CalFields): T.CalEvent => {
    const { time, reminders, ...rest } = f;
    return {
      ...e, ...rest, ...(reminders !== undefined ? { reminders } : {}),
      ...(time ? { start_ms: null, end_ms: null, start_date: null, end_date: null, ...time } : {}),
    } as T.CalEvent;
  };
  on('POST', '/calendar/edits', (_p, b) => {
    const changes: Change[] = [];
    const set = (id: string, after: T.CalEvent | null) => {
      changes.push({ id, before: events.get(id) ?? null, after });
      if (after) events.set(id, after); else events.delete(id);
      return after;
    };
    const results = (b.ops as T.CalOp[]).map((op): T.CalEditResult['results'][number] => {
      if (op.op === 'create') {
        const e = add({ ...blank, cal: op.cal, title: '', id: `new-${op.key}`, ...(op.invite ? { answer: 'none' as const, locked: true } : {}) });
        events.delete(e.id);
        if (op.draft) drafts.delete(op.draft);
        return { ok: true, id: e.id, event: set(e.id, write(e, op.set)) };
      }
      const list = [...events.values()].filter((e) => e.id === op.id || e.series === op.id);
      if (!list.length) return { ok: false, code: 'gone' };
      let last: T.CalEvent | null = null;
      for (const e of list) {
        if (op.op === 'delete') set(e.id, null);
        else if (op.op === 'move') last = set(e.id, { ...e, cal: op.to });
        else {
          let next = write(e, op.set);
          if (op.op === 'series' && op.shift && e.start_ms !== null) {
            const start = e.start_ms + op.shift.days * DAY + op.shift.minutes * 60_000;
            next = { ...next, start_ms: start, end_ms: start + (e.end_ms! - e.start_ms) + op.shift.length_minutes * 60_000 };
          }
          last = set(e.id, next);
        }
      }
      return { ok: true, id: op.id, event: op.op === 'series' ? null : last };
    });
    const old = history.find((h) => h.entry.id === b.entry);
    for (const c of changes) { const o = old?.changes.find((x) => x.id === c.id); if (o) o.after = c.after; else old?.changes.push(c); }
    const all = old?.changes ?? changes;
    const entry: T.CalEntry = {
      id: b.entry, session: b.session, at: now(), label: b.label, undone: false, count: all.length, skipped: 0,
      events: all.map((c) => ({ cal: (c.after ?? c.before)!.cal, id: c.id, at: (c.after ?? c.before)!.start_ms ?? now() })),
    };
    if (old) old.entry = entry; else history.unshift({ entry, changes });
    return ok({ results, entry } satisfies T.CalEditResult);
  });
  on('GET', '/calendar/history', () => ok({ entries: history.map((h) => h.entry) }));
  for (const dir of ['undo', 'redo'] as const) {
    on('POST', `/calendar/history/:id/${dir}`, ({ id }) => {
      const h = history.find((x) => x.entry.id === id);
      if (!h) return missing;
      for (const c of h.changes) { const to = dir === 'undo' ? c.before : c.after; if (to) events.set(c.id, to); else events.delete(c.id); }
      h.entry = { ...h.entry, undone: dir === 'undo' };
      return ok({ entry: h.entry, remaining: 0, stopped: false });
    });
  }
  on('GET', '/calendar/drafts', () => ok({ drafts: [...drafts].map(([id, draft]) => ({ id, draft })) }));
  on('PUT', '/calendar/drafts/:id', ({ id }, b) => { drafts.set(id!, b); return ok({ ok: true }); });
  on('DELETE', '/calendar/drafts/:id', ({ id }) => { drafts.delete(id!); return ok({ ok: true }); });
  on('GET', '/calendar/prefs', () => ok(prefs));
  on('PATCH', '/calendar/prefs', (_p, b) => { prefs = { ...prefs, ...b }; return ok(prefs); });
  on('PUT', '/calendar/travel/:key', ({ key }, b) => {
    const e = [...events.values()].find((x) => x.key === key && !x.block);
    if (!e) return missing;
    e.travel = { mode: b.mode ?? e.travel!.mode, buffer: b.buffer === undefined ? e.travel!.buffer : b.buffer, quiet: b.quiet ?? e.travel!.quiet };
    return ok({ ok: true });
  });
}
