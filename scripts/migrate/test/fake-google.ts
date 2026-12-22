import type { CalendarEvent, CalendarListEntry } from '../src/types';
import type { Clock } from '../src/pacing';

/** In-memory Google Calendar behind a fetch function. One store per account, picked by bearer token. */
export class FakeGoogle {
  readonly accounts = new Map<string, { email: string; calendars: Map<string, { entry: CalendarListEntry; events: Map<string, CalendarEvent> }> }>();
  readonly writes: { token: string; method: string; path: string }[] = [];
  private failQueue: { status: number; reason?: string }[] = [];
  /** Apply the next write, then throw as if the process died before saving progress. */
  crashAfterWrites = -1;
  private seq = 0;

  addAccount(token: string, email: string): void {
    const calendars = new Map();
    calendars.set(email, { entry: { id: email, summary: email, primary: true }, events: new Map() });
    this.accounts.set(token, { email, calendars });
  }
  addCalendar(token: string, id: string, summary: string, description?: string): void {
    this.acct(token).calendars.set(id, { entry: { id, summary, ...(description ? { description } : {}) }, events: new Map() });
  }
  put(token: string, cal: string, ev: CalendarEvent): void {
    this.cal(token, cal).events.set(ev.id!, structuredClone(ev));
  }
  events(token: string, cal: string): CalendarEvent[] {
    return [...this.cal(token, cal).events.values()];
  }
  failNext(...f: { status: number; reason?: string }[]): void {
    this.failQueue.push(...f);
  }

  private acct(token: string) {
    const a = this.accounts.get(token);
    if (!a) throw new Error('unknown token');
    return a;
  }
  private cal(token: string, id: string) {
    const a = this.acct(token);
    const c = a.calendars.get(id === 'primary' ? a.email : id);
    if (!c) throw Object.assign(new Error('nf'), { status: 404 });
    return c;
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const token = String((init?.headers as Record<string, string>)?.Authorization ?? '').replace('Bearer ', '');
    const path = decodeURIComponent(url.pathname.replace('/calendar/v3', ''));
    const q = url.searchParams;
    const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const fail = this.failQueue.shift();
    if (fail) return json(fail.status, { error: { errors: [{ reason: fail.reason }] } });
    try {
      const body = init?.body ? (JSON.parse(String(init.body)) as CalendarEvent) : undefined;
      if (method !== 'GET') this.writes.push({ token, method, path });
      const res = this.route(token, method, path, q, body);
      if (method !== 'GET' && this.crashAfterWrites >= 0 && this.crashAfterWrites-- === 0) throw new Error('simulated crash');
      return res === undefined ? new Response(null, { status: 204 }) : json(200, res);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status) return json(status, { error: { errors: [{ reason: 'notFound' }] } });
      throw e;
    }
  };

  private route(token: string, method: string, path: string, q: URLSearchParams, body?: CalendarEvent): unknown {
    const a = this.acct(token);
    let m: RegExpExecArray | null;
    if (path === '/users/me/calendarList') return { items: [...a.calendars.values()].map((c) => c.entry) };
    if ((m = /^\/users\/me\/calendarList\/(.+)$/.exec(path))) return this.cal(token, m[1]!).entry;
    if (path === '/calendars' && method === 'POST') {
      const id = `new${++this.seq}@group.calendar.google.com`;
      this.addCalendar(token, id, (body as unknown as CalendarListEntry).summary!, (body as unknown as CalendarListEntry).description);
      return { id, summary: (body as unknown as CalendarListEntry).summary };
    }
    if ((m = /^\/calendars\/([^/]+)\/events\/import$/.exec(path))) {
      const c = this.cal(token, m[1]!);
      const existing = [...c.events.values()].find((e) => e.iCalUID === body!.iCalUID && !e.recurringEventId);
      const id = existing?.id ?? `imp${++this.seq}`;
      const ev = { ...body!, id, status: body!.status ?? 'confirmed' } as CalendarEvent;
      c.events.set(id, ev);
      return ev;
    }
    if ((m = /^\/calendars\/([^/]+)\/events\/([^/]+)\/instances$/.exec(path))) {
      const c = this.cal(token, m[1]!);
      return { items: this.instances(c.events, m[2]!, q) };
    }
    if ((m = /^\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(path))) {
      const c = this.cal(token, m[1]!);
      const id = m[2]!;
      let ev = c.events.get(id) ?? this.virtualInstance(c.events, id);
      if (!ev) throw Object.assign(new Error('nf'), { status: 404 });
      if (method === 'GET') return ev;
      if (method === 'PATCH') {
        ev = { ...ev, ...body };
        c.events.set(id, ev);
        return ev;
      }
      if (method === 'DELETE') {
        if (ev.status === 'cancelled') throw Object.assign(new Error('gone'), { status: 410 });
        if (ev.recurringEventId) c.events.set(id, { id, recurringEventId: ev.recurringEventId, originalStartTime: ev.originalStartTime!, status: 'cancelled' });
        else c.events.delete(id);
        return undefined;
      }
    }
    if ((m = /^\/calendars\/([^/]+)\/events$/.exec(path))) {
      const c = this.cal(token, m[1]!);
      if (method === 'POST') {
        const id = `ev${++this.seq}`;
        const ev = { ...body!, id, status: body!.status ?? 'confirmed', iCalUID: `${id}@google.com`, organizer: { email: a.email, self: true } } as CalendarEvent;
        c.events.set(id, ev);
        return ev;
      }
      let items = [...c.events.values()];
      if (q.get('showDeleted') !== 'true') items = items.filter((e) => e.status !== 'cancelled');
      const prop = q.get('privateExtendedProperty');
      if (prop) {
        const [k, v] = prop.split('=');
        items = items.filter((e) => e.extendedProperties?.private?.[k!] === v);
      }
      return { items };
    }
    throw new Error(`fake: no route ${method} ${path}`);
  }

  /** DAILY/WEEKLY with INTERVAL, COUNT, UNTIL; enough for tests. */
  private expand(master: CalendarEvent): CalendarEvent[] {
    const rule = master.recurrence!.find((r) => r.startsWith('RRULE:'))!.slice(6);
    const p = Object.fromEntries(rule.split(';').map((x) => x.split('='))) as Record<string, string>;
    const step = (p.FREQ === 'DAILY' ? 1 : 7) * Number(p.INTERVAL ?? 1) * 86400000;
    const allDay = !!master.start!.date;
    const s0 = Date.parse(allDay ? `${master.start!.date}T00:00:00Z` : master.start!.dateTime!);
    const dur = Date.parse(allDay ? `${master.end!.date}T00:00:00Z` : master.end!.dateTime!) - s0;
    const until = p.UNTIL ? Date.parse(p.UNTIL.replace(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/, (_, y, mo, d, h = '23', mi = '59', s = '59') => `${y}-${mo}-${d}T${h}:${mi}:${s}Z`)) : Infinity;
    const count = p.COUNT ? Number(p.COUNT) : 400;
    const out: CalendarEvent[] = [];
    for (let i = 0, t = s0; i < count && t <= until; i++, t += step) {
      const st = new Date(t).toISOString();
      const en = new Date(t + dur).toISOString();
      const suffix = allDay ? st.slice(0, 10).replace(/-/g, '') : st.replace(/[-:]/g, '').replace(/\.\d+/, '');
      const start = allDay ? { date: st.slice(0, 10) } : { dateTime: st };
      const { recurrence: _r, id: _i, ...rest } = master;
      out.push({ ...rest, id: `${master.id}_${suffix}`, recurringEventId: master.id!, originalStartTime: start, start, end: allDay ? { date: en.slice(0, 10) } : { dateTime: en } });
    }
    return out;
  }

  private virtualInstance(events: Map<string, CalendarEvent>, id: string): CalendarEvent | undefined {
    const master = events.get(id.split('_')[0]!);
    return master?.recurrence ? this.expand(master).find((i) => i.id === id) : undefined;
  }

  private instances(events: Map<string, CalendarEvent>, masterId: string, q: URLSearchParams): CalendarEvent[] {
    const master = events.get(masterId);
    if (!master?.recurrence) return [];
    const tMin = q.get('timeMin') ? Date.parse(q.get('timeMin')!) : -Infinity;
    const tMax = q.get('timeMax') ? Date.parse(q.get('timeMax')!) : Infinity;
    const ms = (t: { date?: string; dateTime?: string }) => Date.parse(t.dateTime ?? `${t.date}T00:00:00Z`);
    let items = this.expand(master).map((i) => events.get(i.id!) ?? i);
    if (q.get('showDeleted') !== 'true') items = items.filter((e) => e.status !== 'cancelled');
    items = items.filter((e) => e.status === 'cancelled' || (ms(e.end!) > tMin && ms(e.start!) < tMax));
    const max = Number(q.get('maxResults') ?? 2500);
    return items.slice(0, max);
  }
}

/** Clock whose sleeps advance time instantly; records every sleep. */
export function fakeClock(start = Date.parse('2026-12-21T12:00:00Z')): Clock & { sleeps: number[]; t: number } {
  const c = {
    t: start,
    sleeps: [] as number[],
    now: () => c.t,
    sleep: async (ms: number) => {
      c.sleeps.push(ms);
      c.t += ms;
    },
    random: () => 0.5,
  };
  return c;
}
