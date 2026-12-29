import type { CalendarEvent } from '../src/google/types';
import { b64urlEncode, utf8 } from '../src/util/encoding';
import { sha256 } from '../src/crypto/random';

/**
 * An in-memory stand-in for the Google endpoints the backend calls: OAuth token
 * exchange and refresh, Calendar events (list with sync/page tokens, insert with
 * client IDs, get, patch, delete-as-tombstone), the calendar list, a push service, Maps
 * (Geocoding + Routes, see FakeMaps) and iCal feeds.
 * It mimics the documented behaviours the backend relies on: 410 for an invalidated
 * sync token, 409 for an existing (or deleted) event ID, tombstones in showDeleted lists.
 */
interface StoredEvent {
  event: CalendarEvent;
  version: number;
}

interface FakeCalendar {
  events: Map<string, StoredEvent>;
}

export interface FakeIdentity {
  sub: string;
  email: string;
}

export class FakeGoogle {
  readonly calendars = new Map<string, FakeCalendar>();
  readonly requests: Array<{ method: string; url: string }> = [];
  pageSize = 2500;
  version = 0;
  readonly invalidTokens = new Set<string>();
  readonly revokedRefreshTokens = new Set<string>();
  grantedScope = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.calendarlist https://www.googleapis.com/auth/calendar.app.created';
  private readonly codes = new Map<string, { identity: FakeIdentity; challenge: string; clientId: string }>();
  pushStatus = 201;
  /** Overrides for the next ID token's claims, to test claim checks. */
  idTokenOverrides: Record<string, unknown> = {};
  failNext: number | null = null;
  private tokenSerial = 0;
  /** Calendars made through POST /calendars: id → summary. */
  readonly createdCalendars = new Map<string, string>();
  /** calendarList colours set with colorRgbFormat. */
  readonly calendarColours = new Map<string, { backgroundColor?: string; foregroundColor?: string }>();
  /** Refuse calendarList.patch as Google does without a calendar-list write scope. */
  denyCalendarListWrite = false;
  /** Calendars deleted by the user: event requests to them answer 404. */
  readonly deletedCalendars = new Set<string>();
  private calendarSerial = 0;
  /** Fake Maps: geocoding by exact address, and computeRoutes. */
  readonly maps = new FakeMaps();
  /** The most recently issued sync token. */
  lastSyncToken(): string {
    return this.issued[this.issued.length - 1] ?? '';
  }
  private readonly issued: string[] = [];

  constructor(readonly clientId = 'client-123.apps.googleusercontent.com') {}

  calendar(id: string): FakeCalendar {
    let c = this.calendars.get(id);
    if (!c) {
      c = { events: new Map() };
      this.calendars.set(id, c);
    }
    return c;
  }

  /** Puts an event in a calendar as if someone edited it in Google Calendar. */
  put(calendarId: string, event: Partial<CalendarEvent> & { id: string }): void {
    this.version++;
    this.calendar(calendarId).events.set(event.id, {
      event: {
        status: 'confirmed', start: { dateTime: '2026-12-22T10:00:00Z' }, end: { dateTime: '2026-12-22T11:00:00Z' },
        updated: new Date(this.now()).toISOString(), htmlLink: `https://calendar.google.com/event?eid=${calendarId}/${event.id}`,
        ...event,
      },
      version: this.version,
    });
  }

  /** Pretend the user approved the consent screen; returns the code Google would send back. */
  issueCode(identity: FakeIdentity, challenge: string): string {
    const code = `code-${this.codes.size + 1}`;
    this.codes.set(code, { identity, challenge, clientId: this.clientId });
    return code;
  }

  count(predicate: (r: { method: string; url: string }) => boolean): number {
    return this.requests.filter(predicate).length;
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    this.requests.push({ method, url: url.href });
    if (this.failNext !== null) {
      const status = this.failNext;
      this.failNext = null;
      return jsonRes({ error: { errors: [{ reason: status === 403 ? 'rateLimitExceeded' : 'backendError' }] } }, status);
    }
    if (url.host === 'oauth2.googleapis.com') return this.token(String(init?.body ?? ''));
    if (url.host === 'www.googleapis.com' && url.pathname.startsWith('/calendar/v3/')) {
      const auth = new Headers(init?.headers).get('Authorization');
      return this.calendarApi(method, url, init?.body ? JSON.parse(String(init.body)) : undefined, auth, new Headers(init?.headers).get('If-Match'));
    }
    if (url.host === 'fcm.googleapis.com') return new Response(null, { status: this.pushStatus });
    if (url.host === 'routes.googleapis.com' || url.host === 'maps.googleapis.com') return this.maps.handle(url, init, this.now());
    const feed = this.feeds.get(url.href);
    if (feed) return new Response(feed.body, { status: feed.status ?? 200, headers: { 'Content-Type': 'text/calendar' } });
    return new Response('not found', { status: 404 });
  };

  private async token(body: string): Promise<Response> {
    const p = new URLSearchParams(body);
    if (p.get('grant_type') === 'refresh_token') {
      const rt = p.get('refresh_token') ?? '';
      if (this.revokedRefreshTokens.has(rt)) return jsonRes({ error: 'invalid_grant' }, 400);
      return jsonRes({ access_token: `at-${rt}-${this.version}`, expires_in: 3599 });
    }
    const grant = this.codes.get(p.get('code') ?? '');
    if (!grant) return jsonRes({ error: 'invalid_grant' }, 400);
    this.codes.delete(p.get('code') ?? '');
    const challenge = b64urlEncode(await sha256(p.get('code_verifier') ?? ''));
    if (challenge !== grant.challenge) return jsonRes({ error: 'invalid_grant' }, 400);
    const claims = {
      iss: 'https://accounts.google.com', aud: grant.clientId, sub: grant.identity.sub, email: grant.identity.email,
      email_verified: true, exp: Math.floor(Date.UTC(2030, 0, 1) / 1000), ...this.idTokenOverrides,
    };
    const idToken = `${b64urlEncode(utf8('{"alg":"RS256"}'))}.${b64urlEncode(utf8(JSON.stringify(claims)))}.sig`;
    return jsonRes({
      access_token: `at-${grant.identity.sub}`, expires_in: 3599, refresh_token: `rt-${grant.identity.sub}`,
      scope: this.grantedScope, id_token: idToken,
    });
  }

  // ---- Accounts (opt-in): which calendar "primary" means, and each account's calendar list ----

  /** sub -> the account's primary calendar ID (its email). Unset: "primary" is one shared calendar. */
  readonly primaryOf = new Map<string, string>();
  /** sub -> calendar list entries. Unset: the list is every calendar. */
  readonly calendarLists = new Map<string, Array<{ id: string; summary?: string; accessRole: string; primary?: boolean; selected?: boolean }>>();
  /** iCal feeds served at these URLs. */
  readonly feeds = new Map<string, { body: string; status?: number }>();
  /** Clock for `updated`; tests set it to their own clock. */
  now: () => number = () => Date.now();

  private subOf(auth: string | null): string | null {
    const m = /^Bearer at-(?:rt-)?([^-]+)/.exec(auth ?? '');
    return m ? m[1]! : null;
  }

  private resolve(calId: string, sub: string | null): string {
    if (calId === 'primary' && sub && this.primaryOf.has(sub)) return this.primaryOf.get(sub)!;
    return calId;
  }

  /** The attendee answers (as Google Calendar would after a click in the main account). */
  respond(calendarId: string, eventId: string, status: 'accepted' | 'tentative' | 'declined' | 'needsAction'): void {
    const cal = this.calendar(calendarId);
    const stored = cal.events.get(eventId) ?? this.materialize(cal, eventId);
    if (!stored) throw new Error(`no event ${eventId} in ${calendarId}`);
    this.version++;
    stored.event = {
      ...stored.event,
      attendees: (stored.event.attendees ?? []).map((a) => (a.self ? { ...a, responseStatus: status } : a)),
    };
    stored.version = this.version;
  }

  /** Creates the stored exception for one week of a series ("<id>_<suffix>"), as Google does on first touch. */
  private materialize(cal: FakeCalendar, id: string): StoredEvent | undefined {
    const m = /^(.+)_(\d{8}(?:T\d{6}Z)?)$/.exec(id);
    if (!m) return undefined;
    const master = cal.events.get(m[1]!);
    if (!master?.event.recurrence || master.event.status === 'cancelled') return undefined;
    const occ = expand(master.event, -Infinity, Infinity, 400).find((o) => o.suffix === m[2]);
    if (!occ) return undefined;
    this.version++;
    const stored: StoredEvent = { event: { ...occ.event }, version: this.version };
    cal.events.set(id, stored);
    return stored;
  }

  private isAccountEmail(email: string): boolean {
    return [...this.primaryOf.values()].includes(email);
  }

  /** Copies an organizer's event into each invited account's primary calendar (same ID). */
  private mirror(organizerCal: string, id: string, wipeExceptions: boolean): void {
    const src = this.calendar(organizerCal).events.get(id);
    if (!src) return;
    for (const a of src.event.attendees ?? []) {
      const email = a.email;
      if (!email || !this.isAccountEmail(email) || email === organizerCal) continue;
      const cal = this.calendar(email);
      if (wipeExceptions) for (const k of [...cal.events.keys()]) if (k.startsWith(`${id}_`)) cal.events.delete(k);
      const prev = cal.events.get(id);
      const prevAnswer = prev?.event.attendees?.find((x) => x.self)?.responseStatus ?? 'needsAction';
      this.version++;
      const { extendedProperties, ...rest } = src.event;
      cal.events.set(id, {
        event: {
          ...rest,
          ...(extendedProperties?.shared ? { extendedProperties: { shared: extendedProperties.shared } } : {}),
          attendees: [{ email, self: true, responseStatus: prevAnswer }],
          htmlLink: `https://calendar.google.com/event?eid=${email}/${id}`,
        },
        version: this.version,
      });
    }
  }

  /** One changed week of the organizer's series, copied into the attendee's series (keeping their answer). */
  private mirrorInstance(organizerCal: string, masterId: string, id: string): void {
    const master = this.calendar(organizerCal).events.get(masterId);
    const src = this.calendar(organizerCal).events.get(id);
    if (!master || !src) return;
    for (const a of master.event.attendees ?? []) {
      if (!a.email || !this.isAccountEmail(a.email)) continue;
      const cal = this.calendar(a.email);
      const prev = cal.events.get(id) ?? this.materialize(cal, id);
      const answer = prev?.event.attendees?.find((x) => x.self)?.responseStatus ?? 'needsAction';
      this.version++;
      const { extendedProperties: _x, ...rest } = src.event;
      cal.events.set(id, { event: { ...rest, attendees: [{ email: a.email, self: true, responseStatus: answer }] }, version: this.version });
    }
  }

  private calendarApi(method: string, url: URL, body: Partial<CalendarEvent> | undefined, auth: string | null, ifMatch: string | null = null): Response {
    const sub = this.subOf(auth);
    const path = url.pathname.replace('/calendar/v3', '');
    if (path === '/calendars' && method === 'POST') {
      const id = `app${++this.calendarSerial}@group.calendar.google.com`;
      const summary = String((body as { summary?: string } | undefined)?.summary ?? '');
      this.createdCalendars.set(id, summary);
      this.calendar(id);
      // An account with its own list sees the new calendar in it; without one the list is every calendar anyway.
      if (sub && this.calendarLists.has(sub)) this.calendarLists.get(sub)!.push({ id, summary, accessRole: 'owner' });
      return jsonRes({ id, summary });
    }
    const listEntry = path.match(/^\/users\/me\/calendarList\/([^/]+)$/);
    if (listEntry && method === 'PATCH') {
      if (this.denyCalendarListWrite) {
        return jsonRes({ error: { errors: [{ reason: 'insufficientPermissions' }], status: 'PERMISSION_DENIED' } }, 403);
      }
      const id = decodeURIComponent(listEntry[1]!);
      if (url.searchParams.get('colorRgbFormat') !== 'true') return jsonRes({ error: { errors: [{ reason: 'invalid' }] } }, 400);
      this.calendarColours.set(id, body as { backgroundColor?: string; foregroundColor?: string });
      return jsonRes({ id, accessRole: 'owner', ...(body as object) });
    }
    if (path === '/users/me/calendarList') {
      if (sub && this.calendarLists.has(sub)) return jsonRes({ items: this.calendarLists.get(sub) });
      return jsonRes({ items: [...this.calendars.keys()].map((id) => ({ id, accessRole: 'owner', primary: id === 'primary' })) });
    }
    const mv = path.match(/^\/calendars\/([^/]+)\/events\/([^/]+)\/move$/);
    if (mv && method === 'POST') {
      const [src, dst] = [this.calendar(this.resolve(decodeURIComponent(mv[1]!), sub)), this.calendar(this.resolve(url.searchParams.get('destination')!, sub))];
      const e = src.events.get(decodeURIComponent(mv[2]!));
      if (!e) return jsonRes({ error: { errors: [{ reason: 'notFound' }] } }, 404);
      if (e.event.recurringEventId) return jsonRes({ error: { errors: [{ reason: 'cannotMoveInstance' }] } }, 400);
      src.events.delete(e.event.id);
      this.version++;
      dst.events.set(e.event.id, { ...e, version: this.version });
      return jsonRes(withEtag(e.event, this.version));
    }
    const m = path.match(/^\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/);
    if (!m) return jsonRes({ error: { errors: [{ reason: 'notFound' }] } }, 404);
    const calId = this.resolve(decodeURIComponent(m[1]!), sub);
    if (this.deletedCalendars.has(calId) || this.deletedCalendars.has(decodeURIComponent(m[1]!))) {
      return jsonRes({ error: { errors: [{ reason: 'notFound' }] } }, 404);
    }
    const cal = this.calendar(calId);
    const eventId = m[2] ? decodeURIComponent(m[2]) : undefined;

    if (!eventId && method === 'GET') return this.list(calId, cal, url.searchParams);
    if (!eventId && method === 'POST') {
      const id = body?.id ?? `gen${++this.version}`;
      if (cal.events.has(id)) return jsonRes({ error: { errors: [{ reason: 'duplicate' }] } }, 409);
      this.put(calId, { ...(body as CalendarEvent), id });
      this.mirror(calId, id, false);
      return jsonRes(cal.events.get(id)!.event);
    }
    const stored = eventId ? cal.events.get(eventId) ?? this.materialize(cal, eventId) : undefined;
    if (!stored) return jsonRes({ error: { errors: [{ reason: 'notFound' }] } }, 404);
    if (method === 'GET') return jsonRes(withEtag(stored.event, stored.version));
    if (method === 'PATCH') {
      if (ifMatch && ifMatch !== `"${stored.version}"`) return jsonRes({ error: { errors: [{ reason: 'conditionNotMet' }] } }, 412);
      this.version++;
      const before = stored.event;
      stored.event = { ...stored.event, ...body, updated: new Date(this.now()).toISOString() };
      // Like Google: null clears a value, also inside start and end.
      for (const k of ['start', 'end'] as const) if (body?.[k]) stored.event[k] = Object.fromEntries(Object.entries({ ...before[k], ...body[k] }).filter(([, v]) => v !== null));
      // Like Google: a clock time with a zone comes back as that moment.
      for (const k of ['start', 'end'] as const) {
        const t = stored.event[k];
        if (t?.dateTime && t.timeZone && !/(Z|[+-]\d\d:\d\d)$/.test(t.dateTime)) stored.event[k] = { ...t, dateTime: new Date(zonedMs(t.dateTime, t.timeZone)).toISOString().replace('.000', '') };
      }
      if (body?.reminders) {
        const r = Object.fromEntries(Object.entries({ ...before.reminders, ...body.reminders }).filter(([, v]) => v !== null)) as NonNullable<typeof before.reminders>;
        if (r.useDefault && r.overrides?.length) return jsonRes({ error: { errors: [{ reason: 'cannotUseDefaultRemindersAndSpecifyOverride' }] } }, 400);
        stored.event.reminders = r;
      }
      stored.version = this.version;
      // Like Google: moving a series or changing its pattern drops its changed weeks, answers included.
      const reshaped = !!before.recurrence && ['start', 'end', 'recurrence'].some((k) => k in (body ?? {}));
      if (reshaped) for (const k of [...cal.events.keys()]) if (k.startsWith(`${eventId}_`)) cal.events.delete(k);
      const masterId = stored.event.recurringEventId;
      if (masterId) this.mirrorInstance(calId, masterId, eventId!);
      else this.mirror(calId, eventId!, reshaped);
      return jsonRes(withEtag(stored.event, stored.version));
    }
    if (method === 'DELETE') {
      if (stored.event.status === 'cancelled') return jsonRes({ error: { errors: [{ reason: 'deleted' }] } }, 410);
      this.version++;
      stored.event = { ...stored.event, status: 'cancelled' };
      stored.version = this.version;
      const masterId = stored.event.recurringEventId;
      if (masterId) this.mirrorInstance(calId, masterId, eventId!);
      else this.mirror(calId, eventId!, false);
      return new Response(null, { status: 204 });
    }
    return jsonRes({}, 405);
  }

  /** Sync token "st:<cal>:<version>"; page token "pt:<offset>:<since>:<snapshot>". */
  private list(calId: string, cal: FakeCalendar, q: URLSearchParams): Response {
    const syncToken = q.get('syncToken');
    const pageToken = q.get('pageToken');
    let since = 0;
    let snapshot = this.version;
    let offset = 0;
    if (pageToken) {
      const [, o, s, snap] = pageToken.split(':');
      offset = Number(o);
      since = Number(s);
      snapshot = Number(snap);
    } else if (syncToken) {
      if (this.invalidTokens.has(syncToken)) return jsonRes({ error: { errors: [{ reason: 'fullSyncRequired' }] } }, 410);
      since = Number(syncToken.split(':')[2]);
    }
    let all: CalendarEvent[];
    const timeMin = q.get('timeMin') ? Date.parse(q.get('timeMin')!) : -Infinity;
    const timeMax = q.get('timeMax') ? Date.parse(q.get('timeMax')!) : Infinity;
    const showDeleted = q.get('showDeleted') === 'true' || !!syncToken;
    if (q.get('singleEvents') === 'true') {
      const out: CalendarEvent[] = [];
      for (const { event } of cal.events.values()) {
        // A changed week is listed through its series; one put without its series stands alone.
        if (event.recurringEventId && cal.events.get(event.recurringEventId)?.event.recurrence) continue;
        if (event.recurrence) {
          if (event.status === 'cancelled') continue;
          for (const occ of expand(event, timeMin, timeMax, 400)) {
            const inst = cal.events.get(occ.event.id)?.event ?? occ.event;
            if (inst.status === 'cancelled' && !showDeleted) continue;
            out.push(inst);
          }
        } else if ((event.status !== 'cancelled' || showDeleted) && overlaps(event, timeMin, timeMax)) out.push(event);
      }
      all = out.sort((a, b) => epochOfFake(a.start) - epochOfFake(b.start));
    } else {
      all = [...cal.events.values()]
        .filter((e) => e.version > since && e.version <= snapshot)
        .filter((e) => showDeleted || e.event.status !== 'cancelled')
        .filter((e) => (e.event.recurrence ? epochOfFake(e.event.start) < timeMax : overlaps(e.event, timeMin, timeMax)))
        .sort((a, b) => a.version - b.version)
        .map((e) => e.event);
      if (q.get('orderBy') === 'startTime') all.sort((a, b) => epochOfFake(a.start) - epochOfFake(b.start));
    }
    const size = Math.min(Number(q.get('maxResults') ?? 250), this.pageSize);
    const page = all.slice(offset, offset + size);
    const more = offset + size < all.length;
    const nextSyncToken = more ? undefined : `st:${calId}:${snapshot}:${++this.tokenSerial}`;
    if (nextSyncToken) this.issued.push(nextSyncToken);
    return jsonRes({
      items: page.map((e) => (q.get('fields')?.includes('items(id)') ? { id: e.id } : withEtag(e, cal.events.get(e.id)?.version ?? 0))),
      ...(more ? { nextPageToken: `pt:${offset + size}:${since}:${snapshot}` } : { nextSyncToken }),
    });
  }
}

const withEtag = (e: CalendarEvent, version: number): CalendarEvent => ({ ...e, etag: `"${version}"` });

export interface LatLng { lat: number; lng: number }

/**
 * Google Geocoding API and Routes API computeRoutes, as far as the backend uses them.
 * Travel times come from `transitMinutes` / `driveMinutes` (by address pair, looked up
 * through the coordinates), defaulting to a distance-based estimate.
 */
export class FakeMaps {
  readonly places = new Map<string, LatLng>();
  readonly calls: Array<{ api: 'geocode' | 'routes'; body?: Record<string, unknown>; headers: Record<string, string>; address?: string }> = [];
  /** "A→B" by address → minutes; null = no route. */
  readonly transitMinutes = new Map<string, number | null>();
  readonly driveMinutes = new Map<string, number | null>();
  readonly bikeMinutes = new Map<string, number | null>();
  readonly walkMinutes = new Map<string, number | null>();
  /** Modes that answer 400 (Google refuses some long walks and rides outright). */
  readonly refuse = new Set<string>();
  /** When set, every Routes call answers 400 as Google does for a bad or restricted key. */
  badKey = false;
  /** Default when a pair isn't listed: ~3 minutes per km plus 10 minutes; transit unless noTransit. */
  noTransit = false;
  failStatus: number | null = null;

  place(address: string, lat: number, lng: number): void {
    this.places.set(address, { lat, lng });
  }

  private nameOf(ll: { latitude: number; longitude: number }): string | undefined {
    for (const [name, p] of this.places) if (Math.abs(p.lat - ll.latitude) < 1e-9 && Math.abs(p.lng - ll.longitude) < 1e-9) return name;
    return undefined;
  }

  count(api: 'geocode' | 'routes'): number {
    return this.calls.filter((c) => c.api === api).length;
  }

  handle(url: URL, init?: RequestInit, now = Date.now()): Response {
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    if (this.failStatus !== null) return jsonRes({ error: { status: 'UNAVAILABLE' } }, this.failStatus);
    if (url.host === 'maps.googleapis.com' && url.pathname === '/maps/api/geocode/json') {
      const address = url.searchParams.get('address') ?? '';
      this.calls.push({ api: 'geocode', headers, address });
      if (!url.searchParams.get('key')) return jsonRes({ status: 'REQUEST_DENIED', results: [] });
      const p = this.places.get(address);
      return jsonRes(p ? { status: 'OK', results: [{ geometry: { location: p } }] } : { status: 'ZERO_RESULTS', results: [] });
    }
    if (url.host === 'routes.googleapis.com' && url.pathname === '/directions/v2:computeRoutes') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, any>;
      this.calls.push({ api: 'routes', body, headers });
      if (!headers['X-Goog-Api-Key'] || !headers['X-Goog-FieldMask']) return jsonRes({ error: { status: 'INVALID_ARGUMENT' } }, 400);
      if (!['TRANSIT', 'DRIVE', 'BICYCLE', 'WALK'].includes(body.travelMode)) return jsonRes({ error: { status: 'INVALID_ARGUMENT' } }, 400);
      if (this.badKey) return jsonRes({ error: { status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }, 400);
      if (this.refuse.has(body.travelMode)) return jsonRes({ error: { status: 'INVALID_ARGUMENT' } }, 400);
      // Stricter than Google (which ignores it): the backend must never send arrivalTime for other modes.
      if (body.arrivalTime && body.travelMode !== 'TRANSIT') return jsonRes({ error: { status: 'INVALID_ARGUMENT' } }, 400);
      if (body.routingPreference && body.travelMode !== 'DRIVE') return jsonRes({ error: { status: 'INVALID_ARGUMENT' } }, 400);
      if (body.arrivalTime && body.departureTime) return jsonRes({ error: { status: 'INVALID_ARGUMENT' } }, 400);
      // Like Google: a time in the past is refused.
      const when = body.arrivalTime ?? body.departureTime;
      if (when && Date.parse(when) < now) return jsonRes({ error: { status: 'INVALID_ARGUMENT' } }, 400);
      const o = body.origin?.location?.latLng;
      const d = body.destination?.location?.latLng;
      const from = o && this.nameOf(o);
      const to = d && this.nameOf(d);
      if (!from || !to) return jsonRes({});
      const table = { TRANSIT: this.transitMinutes, DRIVE: this.driveMinutes, BICYCLE: this.bikeMinutes, WALK: this.walkMinutes }[body.travelMode as string]!;
      const pair = `${from}→${to}`;
      let minutes: number | null;
      if (table.has(pair)) minutes = table.get(pair)!;
      else if (body.travelMode === 'TRANSIT' && this.noTransit) minutes = null;
      else {
        const km = Math.hypot((o.latitude - d.latitude) * 111, (o.longitude - d.longitude) * 68);
        // Transit and driving ~3 min/km + 10; cycling 4 min/km + 2; walking 12 min/km + 1.
        minutes = body.travelMode === 'BICYCLE' ? Math.round(km * 4 + 2) : body.travelMode === 'WALK' ? Math.round(km * 12 + 1) : Math.round(km * 3 + 10);
      }
      return jsonRes(minutes === null ? {} : { routes: [{ duration: `${minutes * 60}s` }] });
    }
    return jsonRes({ error: { status: 'NOT_FOUND' } }, 404);
  }
}

function epochOfFake(t: { dateTime?: string; date?: string }): number {
  if (t.dateTime) return Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(t.dateTime) ? t.dateTime : `${t.dateTime}Z`);
  return Date.parse(`${t.date}T00:00:00Z`);
}

function overlaps(e: CalendarEvent, min: number, max: number): boolean {
  const s = epochOfFake(e.start);
  const en = epochOfFake(e.end ?? e.start);
  return en > min && s < max;
}

/** Occurrences of a DAILY/WEEKLY series (INTERVAL, COUNT, UNTIL), enough for tests. Local times treated as UTC. */
function expand(master: CalendarEvent, min: number, max: number, limit: number): Array<{ suffix: string; event: CalendarEvent }> {
  const rule = master.recurrence?.find((r) => r.startsWith('RRULE:'))?.slice(6) ?? '';
  const parts: Record<string, string> = Object.fromEntries(rule.split(';').map((p) => p.split('=') as [string, string]));
  const step = (parts.FREQ === 'DAILY' ? 1 : 7) * 86_400_000 * Number(parts.INTERVAL ?? 1);
  const count = parts.COUNT ? Number(parts.COUNT) : Infinity;
  const u = parts.UNTIL ? /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(parts.UNTIL) : null;
  const until = u ? Date.UTC(+u[1]!, +u[2]! - 1, +u[3]!, +(u[4] ?? 23), +(u[5] ?? 59), +(u[6] ?? 59)) : Infinity;
  const start = epochOfFake(master.start);
  const dur = epochOfFake(master.end) - start;
  const allDay = !!master.start.date;
  const out: Array<{ suffix: string; event: CalendarEvent }> = [];
  for (let i = 0; i < Math.min(count, limit); i++) {
    const s = start + i * step;
    if (s > until || s >= max) break;
    if (s + dur <= min) continue;
    const iso = new Date(s).toISOString();
    const suffix = allDay ? iso.slice(0, 10).replace(/-/g, '') : `${iso.slice(0, 10).replace(/-/g, '')}T${iso.slice(11, 19).replace(/:/g, '')}Z`;
    const t = (ms: number) => (allDay ? { date: new Date(ms).toISOString().slice(0, 10) } : { dateTime: new Date(ms).toISOString().replace('.000', '') });
    const { recurrence: _r, ...rest } = master;
    out.push({
      suffix,
      event: { ...rest, id: `${master.id}_${suffix}`, recurringEventId: master.id, originalStartTime: t(s), start: t(s), end: t(s + dur) },
    });
  }
  return out;
}

function jsonRes(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

/** "2027-01-04T10:00:00" on the clock of a zone, as a moment. */
function zonedMs(local: string, zone: string): number {
  const asUtc = Date.parse(`${local}Z`);
  const wall = (ms: number) => Date.parse(`${new Date(ms).toLocaleString('sv-SE', { timeZone: zone }).replace(' ', 'T')}Z`);
  const first = asUtc - (wall(asUtc) - asUtc);
  return first - (wall(first) - asUtc);
}
