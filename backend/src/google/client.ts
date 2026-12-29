import { AppError, type Budget } from '../brain/errors';
import type { CalendarEvent, CalendarListEntry, ConnectionRole, EventListPage } from './types';

const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';

export interface GoogleDeps {
  fetch: typeof fetch;
  budget: Budget;
  accessToken(role: ConnectionRole): Promise<string>;
  /** Forget a cached access token (after a 401). */
  invalidate(role: ConnectionRole): void;
  /** Counts calls for Settings > Advanced. */
  count(api: 'calendar'): void;
}

export type SendUpdates = 'none' | 'all' | 'externalOnly';

/**
 * Thin Google Calendar client. Every call takes one unit of the tick's budget.
 * Failures become AppError('google_error', retryable, { http, reason }): the HTTP status
 * and Google's reason code only, never Google's message text.
 */
export class GoogleClient {
  constructor(private readonly deps: GoogleDeps) {}

  async listEvents(role: ConnectionRole, calendarId: string, query: Record<string, string>): Promise<EventListPage> {
    const page = await this.call<EventListPage>(role, 'GET', `/calendars/${enc(calendarId)}/events`, { query });
    return { ...page, items: page.items ?? [] };
  }

  getEvent(role: ConnectionRole, calendarId: string, eventId: string): Promise<CalendarEvent> {
    return this.call(role, 'GET', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
  }

  insertEvent(role: ConnectionRole, calendarId: string, event: Partial<CalendarEvent>, sendUpdates: SendUpdates = 'externalOnly'): Promise<CalendarEvent> {
    return this.call(role, 'POST', `/calendars/${enc(calendarId)}/events`, { query: { sendUpdates }, body: event });
  }

  patchEvent(role: ConnectionRole, calendarId: string, eventId: string, patch: Partial<CalendarEvent>, sendUpdates: SendUpdates = 'externalOnly', ifMatch?: string): Promise<CalendarEvent> {
    return this.call(role, 'PATCH', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, { query: { sendUpdates }, body: patch, ...(ifMatch ? { ifMatch } : {}) });
  }

  /** Moves a whole event (never one week of a series) to another calendar of the same account; its ID stays. */
  moveEvent(role: ConnectionRole, calendarId: string, eventId: string, destination: string, sendUpdates: SendUpdates = 'none'): Promise<CalendarEvent> {
    return this.call(role, 'POST', `/calendars/${enc(calendarId)}/events/${enc(eventId)}/move`, { query: { destination, sendUpdates } });
  }

  /** Already gone (404/410) counts as success. */
  async deleteEvent(role: ConnectionRole, calendarId: string, eventId: string, sendUpdates: SendUpdates = 'externalOnly'): Promise<void> {
    try {
      await this.call(role, 'DELETE', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, { query: { sendUpdates } });
    } catch (err) {
      if (err instanceof AppError && (err.params.http === 404 || err.params.http === 410)) return;
      throw err;
    }
  }

  /** Creates a calendar (under calendar.app.created it counts as app-created). */
  insertCalendar(role: ConnectionRole, body: { summary: string; timeZone?: string }): Promise<{ id: string; summary?: string }> {
    return this.call(role, 'POST', '/calendars', { body });
  }

  /** One page of the account's calendar list. */
  listCalendarsPage(role: ConnectionRole, pageToken?: string): Promise<{ items?: CalendarListEntry[]; nextPageToken?: string }> {
    const query: Record<string, string> = { maxResults: '250' };
    if (pageToken) query.pageToken = pageToken;
    return this.call(role, 'GET', '/users/me/calendarList', { query });
  }

  /** Sets a calendar's colour in the account's calendar list with any hex colour. */
  patchCalendarListColour(role: ConnectionRole, calendarId: string, backgroundColor: string, foregroundColor: string): Promise<CalendarListEntry> {
    return this.call(role, 'PATCH', `/users/me/calendarList/${enc(calendarId)}`, {
      query: { colorRgbFormat: 'true' }, body: { backgroundColor, foregroundColor },
    });
  }

  private async call<T>(
    role: ConnectionRole,
    method: string,
    path: string,
    opts: { query?: Record<string, string>; body?: unknown; /** Only if the event is still at this version (412 otherwise). */ ifMatch?: string } = {}
  ): Promise<T> {
    const token = await this.deps.accessToken(role);
    this.deps.budget.take();
    this.deps.count('calendar');
    const qs = opts.query && Object.keys(opts.query).length ? `?${new URLSearchParams(opts.query)}` : '';
    let res: Response;
    try {
      res = await this.deps.fetch(`${CALENDAR_API}${path}${qs}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(opts.ifMatch ? { 'If-Match': opts.ifMatch } : {}),
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      });
    } catch {
      throw new AppError('google_error', true, { http: 0 });
    }
    if (res.ok) {
      if (res.status === 204) return undefined as T;
      try {
        const text = await res.text();
        return (text ? JSON.parse(text) : undefined) as T;
      } catch {
        // Cut off mid-body, or not JSON (a proxy's HTML page): try again later.
        throw new AppError('google_error', true, { http: res.status, reason: 'bad_body' });
      }
    }
    const reason = await googleReason(res);
    if (res.status === 401) this.deps.invalidate(role);
    throw new AppError('google_error', isRetryable(res.status, reason), { http: res.status, ...(reason ? { reason } : {}) });
  }
}

function enc(s: string): string {
  return encodeURIComponent(s);
}

async function googleReason(res: Response): Promise<string | undefined> {
  try {
    const data = (await res.json()) as { error?: { errors?: Array<{ reason?: string }>; status?: string } };
    const reason = data.error?.errors?.[0]?.reason ?? data.error?.status;
    return reason && /^[A-Za-z_]{1,64}$/.test(reason) ? reason : undefined;
  } catch {
    return undefined;
  }
}

export function isRetryable(status: number, reason?: string): boolean {
  if (status === 401 || status === 429 || status >= 500) return true;
  if (status === 403 && (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded' || reason === 'quotaExceeded')) return true;
  return false;
}

export function httpStatusOf(err: unknown): number | undefined {
  return err instanceof AppError && typeof err.params.http === 'number' ? err.params.http : undefined;
}
