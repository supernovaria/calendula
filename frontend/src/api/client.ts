/**
 * The typed client for /api/v1 (UI-SPEC 6). Same origin, session cookie. Errors come back
 * as ApiError with the backend's `{ error: { code, field?, params? } }`. A 401 shows the landing
 * page (lib/signin.ts). In the demo (lib/demo.ts), or with the mock on (`?mock` in dev or in a mock
 * build), requests go to an in-memory fake backend instead (src/api/mock/), loaded only then, as
 * its own chunk.
 */
import type * as T from './types';
import { demo } from '../lib/demo';
import { rememberSignedOut, rememberSignIn, setKnownSignedIn, view } from '../lib/signin';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    /** `bad_response`: a 2xx whose body isn't JSON (a proxy or gate page answered instead). `in_demo`: needs Google, which the demo doesn't reach. */
    readonly code: T.ErrorCode | 'network_error' | 'bad_response' | 'in_demo',
    readonly field?: string,
    readonly params: Record<string, string | number> = {},
  ) {
    super(`${status} ${code}${field ? ` (${field})` : ''}`);
  }
}

export const SIGN_IN_URL = '/auth/google/start?role=signin';
const MOCK_KEY = 'calendula.mock';

/**
 * Mock mode exists only in the dev server and in mock builds (`npm run build:mock`, i.e. `--mode mock`, or
 * VITE_MOCK=1). In a normal build this is the literal `false`, so the mock server, its fixtures and every
 * mock-only branch are dropped from the bundle and `?mock` does nothing on the real site.
 */
export const MOCK_AVAILABLE: boolean = import.meta.env.DEV || import.meta.env.MODE === 'mock' || import.meta.env.VITE_MOCK === '1';

/** The mock scenario ('' = off): `?mock`, `?mock=empty`, `?mock=error`, `?mock=slow`, `?mock=problems`, `?mock=signedout`. */
export const mockScenario: string = (() => {
  if (!MOCK_AVAILABLE || typeof window === 'undefined') return '';
  const q = new URLSearchParams(window.location.search);
  let scenario = '';
  try {
    if (q.has('mock')) sessionStorage.setItem(MOCK_KEY, q.get('mock') || 'default');
    scenario = sessionStorage.getItem(MOCK_KEY) ?? '';
  } catch {
    if (q.has('mock')) scenario = q.get('mock') || 'default';
  }
  if (!scenario && (import.meta.env.VITE_MOCK === '1' || import.meta.env.MODE === 'mock')) scenario = 'default';
  return scenario === 'off' ? '' : scenario;
})();

/**
 * Whether requests go to the mock backend: the demo (any build, scenario 'default' unless a dev
 * `?mock=` picks another), or the dev / mock-build mock. Read at call time (tests switch the demo).
 */
export function mockOn(): boolean {
  return demo || (MOCK_AVAILABLE && !!mockScenario);
}

type MockHandler = (method: string, path: string, body: unknown) => Promise<{ status: number; body: unknown }>;
let mockHandler: Promise<MockHandler> | null = null;

function loadMock(): Promise<MockHandler> {
  if (!MOCK_AVAILABLE && !demo) throw new Error('mock mode is not in this build');
  mockHandler ??= import('./mock/server').then((m) => m.createMockServer((MOCK_AVAILABLE && mockScenario) || 'default'));
  return mockHandler;
}

/**
 * Leaves the app for a URL the backend handed us (Google's page to link an account). The demo
 * stays put and throws ApiError `in_demo`, which the caller shows where the button is; the dev
 * mock only logs.
 */
export function navigateAway(url: string): void {
  if (demo) throw new ApiError(0, 'in_demo');
  if (mockOn()) {
    console.info('[mock] would navigate to', url);
    return;
  }
  window.location.assign(url);
}

let signingIn = false;
/**
 * Leaves for Google's sign-in (the landing page's and the demo band's "Sign in"), noting when, so
 * the return starts in the app. Only the dev `?mock` stays put (there's no /auth behind it).
 */
export function startSignIn(): void {
  rememberSignIn();
  if (MOCK_AVAILABLE && mockScenario && !demo) { console.info('[mock] would navigate to', SIGN_IN_URL); return; }
  signingIn = true;
  window.location.assign(SIGN_IN_URL);
}

/** A 401: the session is gone. The landing page replaces the app (once; every page asks at once). */
function toLanding(): void {
  setKnownSignedIn(false);
  if (view.value.kind === 'app') view.value = { kind: 'landing', reason: { kind: 'not_signed_in' }, probe: false };
}

/**
 * The landing page's quiet check for a session the browser forgot about (lib/signin.ts): a 200 from
 * GET /me switches to the app. Anything else leaves the landing page as it is.
 */
export async function probeSession(): Promise<boolean> {
  if (mockOn()) return false;
  try {
    const res = await fetch('/api/v1/me', { credentials: 'include', headers: { Accept: 'application/json' } });
    if (!res.ok) return false;
    // Only a real answer counts (not an HTML page from a proxy, a gate or a server without /api).
    const me = (await res.json().catch(() => null)) as Partial<T.Me> | null;
    if (!me || typeof me !== 'object' || !me.account) return false;
    setKnownSignedIn(true);
    view.value = { kind: 'app' };
    return true;
  } catch {
    return false;
  }
}

/** When `beforeunload` last fired (ms), or null. A cancelled leave mustn't hush errors for long. */
let beforeUnloadAt: number | null = null;
/** Set on `pagehide`; cleared when the page comes back from the back/forward cache. */
let pageHidden = false;
const BEFOREUNLOAD_GRACE_MS = 5_000;

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeunload', () => { beforeUnloadAt = Date.now(); });
  window.addEventListener('pagehide', () => { pageHidden = true; });
  window.addEventListener('pageshow', (e) => {
    if (!(e as PageTransitionEvent).persisted) return;
    // Back from Google (or elsewhere) via the back/forward cache: this page is live again.
    pageHidden = false;
    beforeUnloadAt = null;
    signingIn = false;
  });
}

/**
 * Whether a fetch that threw did so because the page is going away (a sign-in redirect under
 * way, the tab unloading) or the request was aborted, rather than because the network failed.
 */
export function isLeavingError(err: unknown, now = Date.now()): boolean {
  if (signingIn || pageHidden) return true;
  if (beforeUnloadAt !== null && now - beforeUnloadAt >= 0 && now - beforeUnloadAt < BEFOREUNLOAD_GRACE_MS) return true;
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

/** Test hook: forget the page-leaving state. */
export function resetLeavingForTests(): void {
  signingIn = false;
  pageHidden = false;
  beforeUnloadAt = null;
}

let keepalive = false;
/**
 * Runs `fn`; requests it starts synchronously get `keepalive`, so they finish after the page is gone
 * (the undo snackbar sends held-back actions on pagehide).
 */
export function keepaliveDuring<T>(fn: () => T): T {
  keepalive = true;
  try { return fn(); } finally { keepalive = false; }
}

export async function request<R>(method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<R> {
  let status: number;
  let data: unknown;
  if (mockOn()) {
    const res = await (await loadMock())(method, path, body);
    status = res.status;
    data = res.body;
  } else {
    let res: Response;
    try {
      res = await fetch(`/api/v1${path}`, {
        method,
        credentials: 'include',
        headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        ...(keepalive ? { keepalive: true } : {}),
        ...init,
      });
    } catch (err) {
      // Cancelled by the page leaving (the first 401's sign-in redirect stops the others) or
      // aborted: never settle, like the 401 path, so "Couldn't reach Calendula" doesn't flash up.
      if (isLeavingError(err)) return new Promise<R>(() => {});
      throw new ApiError(0, 'network_error');
    }
    status = res.status;
    const ok = status >= 200 && status < 300;
    if (status === 204 || status === 205) data = null;
    else {
      try {
        data = await res.json();
      } catch {
        // An error page without JSON still reads by its status below; a success without it is unusable.
        if (ok) throw new ApiError(status, 'bad_response');
        data = null;
      }
    }
  }
  if (status === 401) {
    toLanding();
    // The app is going away; never settle, so no error flashes up meanwhile.
    return new Promise<R>(() => {});
  }
  if (!mockOn() && status < 500) setKnownSignedIn(true);
  if (status >= 400) {
    const e = (data as T.ApiErrorBody | null)?.error;
    throw new ApiError(status, e?.code ?? 'internal_error', e?.field, e?.params ?? {});
  }
  return data as R;
}

const get = <R>(p: string) => request<R>('GET', p);
const post = <R>(p: string, b: unknown = {}) => request<R>('POST', p, b);
const patch = <R>(p: string, b: unknown) => request<R>('PATCH', p, b);
const del = <R>(p: string, b?: unknown) => request<R>('DELETE', p, b);
const put = <R>(p: string, b: unknown) => request<R>('PUT', p, b); // Travel: override
const id = encodeURIComponent;

/** Every endpoint in UI-SPEC 6, typed. */
export const api = {
  me: () => get<T.Me>('/me'),
  status: () => get<T.Status>('/status'),
  /** Asks the backend to check the calendars now: 202 with the check's `pending`; poll /status until it clears. */
  checkNow: () => post<{ pending: T.Pending | null }>('/check'),
  activity: (cursor: number | null = null) => get<T.ActivityPage>(cursor === null ? '/log' : `/log?cursor=${cursor}`),
  needsYou: (itemId: string, action: T.NeedsYouAction) => post<{ ok: true } | { url: string }>(`/needs-you/${id(itemId)}/${action}`),

  sources: () => get<{ sources: T.Source[] }>('/sources'),
  addSource: (b: T.NewSource) => post<T.SourceDetail | { pending: T.Pending }>('/sources', b),
  source: (sid: string) => get<T.SourceDetail>(`/sources/${id(sid)}`),
  patchSource: (sid: string, b: T.SourcePatch) => patch<T.SourceDetail>(`/sources/${id(sid)}`, b),
  deleteSource: (sid: string) => del<T.Deleted>(`/sources/${id(sid)}`),
  restoreSource: (sid: string) => post<T.SourceDetail>(`/sources/${id(sid)}/restore`),
  sourceEvents: (sid: string, state: T.SourceEventFilter = 'all') => get<T.SourceEvents>(`/sources/${id(sid)}/events?state=${state}`),
  sourceEventAction: (sid: string, eid: string, action: T.SourceEventAction) =>
    post<{ ok: true; state?: string; pending?: T.Pending }>(`/sources/${id(sid)}/events/${id(eid)}/${action}`),
  senderCalendars: () => get<T.SenderCalendars>('/sender/calendars'),
  addRegularEvent: (b: T.RegularEventRequest) => post<T.RegularEventCreated>('/regular-events', b),

  templates: () => get<T.Templates>('/templates'),
  template: (tid: string) => get<T.Template>(`/templates/${id(tid)}`),
  addTemplate: (b: { name: string; rules?: Partial<T.Rules>; is_default?: boolean }) => post<T.Template>('/templates', b),
  patchTemplate: (tid: string, b: { name?: string; rules?: Partial<T.Rules>; is_default?: true }) => patch<T.Template>(`/templates/${id(tid)}`, b),
  deleteTemplate: (tid: string) => del<T.Deleted>(`/templates/${id(tid)}`),
  restoreTemplate: (tid: string) => post<T.Template>(`/templates/${id(tid)}/restore`),

  travel: () => get<T.Travel>('/travel'),
  patchTravel: (b: T.TravelPatch) => patch<T.Travel>('/travel', b),
  // Travel: upcoming events and per-event overrides
  upcoming: () => get<T.Upcoming>('/travel/upcoming'),
  setOverride: (key: string, mode: T.OverrideMode) => put<T.OverrideResult>(`/travel/upcoming/${id(key)}/override`, { mode }),
  periods: () => get<{ periods: T.Period[] }>('/periods'),
  addPeriod: (b: T.PeriodInput) => post<T.Period>('/periods', b),
  patchPeriod: (pid: string, b: Partial<T.PeriodInput>) => patch<T.Period>(`/periods/${id(pid)}`, b),
  deletePeriod: (pid: string) => del<{ ok: true; id: string }>(`/periods/${id(pid)}`),
  restorePeriod: (pid: string) => post<T.Period>(`/periods/${id(pid)}/restore`),
  mainCalendars: () => get<T.MainCalendars>('/connections/main/calendars'),

  // The calendar page
  calendarRange: (from: number, to: number, fresh = false) => get<T.CalRange>(`/calendar/range?from=${from}&to=${to}${fresh ? '&fresh=1' : ''}`),
  calendarEdit: (b: { entry: string; session: string; label: string; notify: boolean; ops: T.CalOp[] }) => post<T.CalEditResult>('/calendar/edits', b),
  calendarHistory: () => get<{ entries: T.CalEntry[] }>('/calendar/history'),
  /** Long entries take several calls: `remaining` events are left. */
  calendarRevert: (eid: string, dir: 'undo' | 'redo') => post<{ entry: T.CalEntry; remaining: number; stopped: boolean }>(`/calendar/history/${id(eid)}/${dir}`),
  calendarDrafts: () => get<{ drafts: Array<{ id: string; draft: unknown }> }>('/calendar/drafts'),
  putCalendarDraft: (did: string, draft: unknown) => put<{ ok: true }>(`/calendar/drafts/${id(did)}`, draft),
  deleteCalendarDraft: (did: string) => del<{ ok: true }>(`/calendar/drafts/${id(did)}`),
  calendarPrefs: () => get<T.CalPrefs>('/calendar/prefs'),
  patchCalendarPrefs: (b: T.CalPrefs) => patch<T.CalPrefs>('/calendar/prefs', b),
  calendarTravel: (key: string, b: { start_ms: number; end_ms: number; mode?: T.OverrideMode; buffer?: number | null; quiet?: boolean }) =>
    put<{ ok: true }>(`/calendar/travel/${id(key)}`, b),

  connections: () => get<T.Connections>('/connections'),
  /** First link too. Navigate to the returned url. */
  reconnect: (role: T.ConnectionRole, replace = false) => post<{ url: string }>(`/connections/${role}/reconnect`, replace ? { replace: true } : {}),
  invitationsConfig: () => get<T.InvitationsConfig>('/invitations/config'),
  patchInvitationsConfig: (b: Partial<Omit<T.InvitationsConfig, 'maybe_calendar' | 'optional_calendar'>>) => patch<T.InvitationsConfig>('/invitations/config', b),
  notifications: () => get<T.NotificationSettings>('/notifications'),
  patchNotifications: (b: { kinds?: Partial<Record<T.NotificationKind, boolean>>; leave_threshold_minutes?: number; quiet_hours?: { from: string; to: string } | null }) =>
    patch<T.NotificationSettings>('/notifications', b),
  vapidKey: () => get<{ key: string }>('/push/vapid-key'),
  subscribePush: (b: { endpoint: string; keys: { p256dh: string; auth: string } }) => post<{ id: string }>('/push/subscriptions', b),
  unsubscribePush: (endpoint: string) => del<{ ok: true }>('/push/subscriptions', { endpoint }),
  testPush: (endpoint?: string) => post<T.PushTestResult>('/push/test', endpoint ? { endpoint } : {}),
  sessions: () => get<T.Sessions>('/sessions'),
  revokeSession: (sid: string) => del<{ ok: true }>(`/sessions/${id(sid)}`),
  revokeAllSessions: () => post<{ revoked: number }>('/sessions/revoke-all'),
  system: () => get<T.SystemInfo>('/system'),
  appearance: () => get<T.Appearance>('/appearance'),
  patchAppearance: (b: Partial<T.Appearance>) => patch<T.Appearance>('/appearance', b),
};

/** POST /auth/logout (outside /api/v1); throws ApiError when it didn't happen, so the caller can say so. */
export async function signOut(): Promise<void> {
  // The demo has no session: signing out there leaves the demo.
  if (demo) { window.location.assign('/'); return; }
  if (!mockOn()) {
    let res: Response;
    try {
      res = await fetch('/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {
      throw new ApiError(0, 'network_error');
    }
    if (!res.ok) {
      const e = ((await res.json().catch(() => null)) as T.ApiErrorBody | null)?.error;
      throw new ApiError(res.status, e?.code ?? 'internal_error', e?.field, e?.params ?? {});
    }
  }
  setKnownSignedIn(false);
  // The landing page says "Signed out." (the next load, or at once in the mock).
  if (mockOn()) { view.value = { kind: 'landing', reason: { kind: 'signed_out' }, probe: false }; return; }
  rememberSignedOut();
  navigateAway('/');
}

/** Whether an error means "this endpoint isn't there yet" (older backend). */
export function isMissingEndpoint(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501);
}
