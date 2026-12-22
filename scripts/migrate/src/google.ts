import { HttpError, Pacer, withRetry, type Clock, type RetryOptions, DEFAULT_RETRY } from './pacing';
import type { CalendarEvent, CalendarListEntry, EventPage } from './types';

export const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';

export interface TokenSource {
  /** A valid access token; `fresh` forces a refresh (after a 401). */
  get(fresh?: boolean): Promise<string>;
}

export interface ClientOptions {
  fetch: typeof fetch;
  tokens: TokenSource;
  clock: Clock;
  /** Spacing between writes in ms (reads are spaced by a quarter of it). */
  writeIntervalMs?: number;
  retry?: RetryOptions;
  /** Refuse every non-GET request: the old account must never change. */
  readOnly: boolean;
  onRetry?: (delayMs: number, err: unknown) => void;
}

const enc = encodeURIComponent;

export class CalendarClient {
  private readonly writes: Pacer;
  private readonly reads: Pacer;
  /** Counts of calls made, for the report. */
  readonly calls = { read: 0, write: 0, retries: 0 };

  constructor(private readonly o: ClientOptions) {
    const interval = o.writeIntervalMs ?? 500;
    this.writes = new Pacer(o.clock, interval);
    this.reads = new Pacer(o.clock, Math.round(interval / 4));
  }

  // ---- reads ----

  calendarListEntry(id: string): Promise<CalendarListEntry> {
    return this.call('GET', `/users/me/calendarList/${enc(id)}`);
  }

  async calendarList(): Promise<CalendarListEntry[]> {
    const out: CalendarListEntry[] = [];
    let pageToken: string | undefined;
    do {
      const q: Record<string, string> = { maxResults: '250' };
      if (pageToken) q.pageToken = pageToken;
      const page = await this.call<{ items?: CalendarListEntry[]; nextPageToken?: string }>('GET', '/users/me/calendarList', { query: q });
      out.push(...(page.items ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return out;
  }

  /** Every event of a calendar, series as masters plus their exceptions (cancelled ones included). */
  async listAll(calendarId: string, extra: Record<string, string> = {}): Promise<CalendarEvent[]> {
    const out: CalendarEvent[] = [];
    let pageToken: string | undefined;
    do {
      const q: Record<string, string> = { singleEvents: 'false', showDeleted: 'true', maxResults: '2500', ...extra };
      if (pageToken) q.pageToken = pageToken;
      const page = await this.call<EventPage>('GET', `/calendars/${enc(calendarId)}/events`, { query: q });
      out.push(...(page.items ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return out;
  }

  getEvent(calendarId: string, eventId: string): Promise<CalendarEvent> {
    return this.call('GET', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
  }

  /** Instances of a series in [timeMin, timeMax); cancelled ones left out unless asked. */
  async instances(
    calendarId: string,
    eventId: string,
    opts: { timeMin?: string; timeMax?: string; maxResults?: number; showDeleted?: boolean } = {}
  ): Promise<CalendarEvent[]> {
    const out: CalendarEvent[] = [];
    let pageToken: string | undefined;
    do {
      const q: Record<string, string> = { maxResults: String(opts.maxResults ?? 2500) };
      if (opts.timeMin) q.timeMin = opts.timeMin;
      if (opts.timeMax) q.timeMax = opts.timeMax;
      if (opts.showDeleted) q.showDeleted = 'true';
      if (pageToken) q.pageToken = pageToken;
      const page = await this.call<EventPage>('GET', `/calendars/${enc(calendarId)}/events/${enc(eventId)}/instances`, { query: q });
      out.push(...(page.items ?? []));
      pageToken = opts.maxResults ? undefined : page.nextPageToken;
    } while (pageToken);
    return out;
  }

  // ---- writes (new account only) ----

  insertCalendar(summary: string, description: string, timeZone: string): Promise<CalendarListEntry> {
    return this.call('POST', '/calendars', { body: { summary, description, timeZone } });
  }

  insertEvent(calendarId: string, event: CalendarEvent): Promise<CalendarEvent> {
    return this.call('POST', `/calendars/${enc(calendarId)}/events`, { query: { sendUpdates: 'none' }, body: event });
  }

  importEvent(calendarId: string, event: CalendarEvent): Promise<CalendarEvent> {
    return this.call('POST', `/calendars/${enc(calendarId)}/events/import`, { body: event });
  }

  patchEvent(calendarId: string, eventId: string, patch: CalendarEvent): Promise<CalendarEvent> {
    return this.call('PATCH', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, { query: { sendUpdates: 'none' }, body: patch });
  }

  /** Already gone (404/410) counts as done. */
  async deleteEvent(calendarId: string, eventId: string): Promise<void> {
    try {
      await this.call('DELETE', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, { query: { sendUpdates: 'none' } });
    } catch (err) {
      if (err instanceof HttpError && (err.status === 404 || err.status === 410)) return;
      throw err;
    }
  }

  private async call<T>(method: string, path: string, opts: { query?: Record<string, string>; body?: unknown } = {}): Promise<T> {
    const isWrite = method !== 'GET';
    if (isWrite && this.o.readOnly) throw new Error(`Refusing ${method} on the read-only (old) account`);
    const qs = opts.query && Object.keys(opts.query).length ? `?${new URLSearchParams(opts.query)}` : '';
    const url = `${CALENDAR_API}${path}${qs}`;
    let refreshed = false;
    return withRetry(
      async () => {
        await (isWrite ? this.writes : this.reads).wait();
        if (isWrite) this.calls.write++;
        else this.calls.read++;
        const token = await this.o.tokens.get();
        const res = await this.o.fetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        });
        if (res.status === 401 && !refreshed) {
          refreshed = true;
          await this.o.tokens.get(true);
          throw new HttpError(503, 'tokenRefreshed', method, path); // retried once with the new token
        }
        if (!res.ok) {
          const reason = await errorReason(res);
          const err = new HttpError(res.status, reason, method, path);
          if (res.status === 429 || (res.status === 403 && reason && /limit|quota/i.test(reason))) {
            this.writes.pushBack(2000);
          }
          throw err;
        }
        if (res.status === 204) return undefined as T;
        const text = await res.text();
        return (text ? JSON.parse(text) : undefined) as T;
      },
      this.o.clock,
      this.o.retry ?? DEFAULT_RETRY,
      (delay, err) => {
        this.calls.retries++;
        this.o.onRetry?.(delay, err);
      }
    );
  }
}

/** Google's reason code only, never its message (it can echo event data). */
async function errorReason(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { error?: { errors?: { reason?: string }[]; status?: string } };
    return body.error?.errors?.[0]?.reason ?? body.error?.status;
  } catch {
    return undefined;
  }
}
