/**
 * public/sw.js keeps its own copy of the push wording (it's a plain script with no imports).
 * These tests load it with a fake worker scope and check it says exactly what
 * src/wording pushWords() says, opens the same page, and leaves /api, /auth and the manifest alone.
 */
import { describe, expect, it } from 'vitest';
import type { PushPayload } from '../../api/types';
import { pushWords } from '../../wording';
import swSource from '../../../public/sw.js?raw';

type Handler = (e: unknown) => void;

function loadWorker() {
  const handlers: Record<string, Handler> = {};
  const shown: Array<{ title: string; opts: { body: string; tag: string; icon: string; data: { url: string } } }> = [];
  const messages: unknown[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin: 'https://cal.example' },
    addEventListener: (type: string, h: Handler) => { handlers[type] = h; },
    registration: { showNotification: async (title: string, opts: never) => { shown.push({ title, opts }); } },
    clients: {
      windows: [] as Array<{ url: string; focus: () => Promise<unknown>; postMessage: (m: unknown) => void }>,
      matchAll: async () => self.clients.windows,
      openWindow: async (u: string) => { opened.push(u); },
    },
  } as Record<string, any>;
  const caches = { open: async () => ({ match: async () => undefined, put: async () => undefined }) };
  new Function('self', 'caches', swSource)(self, caches);
  const words = self.calendulaWords as { pushWords: (p: unknown, now: number) => { title: string; body: string; url: string } };
  const run = async (type: string, event: Record<string, unknown>) => {
    let wait: Promise<unknown> = Promise.resolve();
    handlers[type]!({ ...event, waitUntil: (p: Promise<unknown>) => { wait = p; } });
    await wait;
  };
  return { self, words, shown, messages, opened, run, bypass: self.calendulaBypass as (p: string) => boolean };
}

const now = new Date(2026, 11, 21, 14, 30).getTime();
const iso = (d: number, h: number, m = 0) => new Date(2026, 11, 21 + d, h, m).toISOString();

const PAYLOADS: PushPayload[] = [
  { kind: 'leave_time_changed', event_start: iso(0, 19), old_leave: iso(0, 18, 40), new_leave: iso(0, 18, 28) },
  { kind: 'going_changed', change: 'moved', event_start: iso(4, 20), old_start: iso(3, 20), place_changed: false },
  { kind: 'going_changed', change: 'moved', event_start: iso(1, 9, 15) },
  { kind: 'going_changed', change: 'place_changed', event_start: iso(1, 20), old_start: iso(1, 20), place_changed: true },
  { kind: 'going_changed', change: 'cancelled', event_start: iso(2, 20) },
  { kind: 'health', problem: 'connection_broken', needs_you_id: 'n1', role: 'sender' },
  { kind: 'health', problem: 'source_stale', needs_you_id: 'n2', source_id: 'src_luma' },
  { kind: 'health', problem: 'source_error', needs_you_id: 'n3', source_id: 'src/x', code: 'ical_invalid' },
  { kind: 'health', problem: 'source_error', needs_you_id: 'n4', source_id: 's', code: 'google_error' },
  { kind: 'health', problem: 'job_failed', needs_you_id: 'n5', code: 'budget_exhausted', job_kind: 'invitations.relay' },
  { kind: 'test' },
];

describe('service worker', () => {
  it('words every push payload exactly like src/wording', () => {
    const { words } = loadWorker();
    for (const p of PAYLOADS) expect(words.pushWords(p, now)).toEqual(pushWords(p, now));
  });

  it('shows the example lines from UI-SPEC 8', () => {
    const { words } = loadWorker();
    expect(words.pushWords(PAYLOADS[0], now).body).toBe('Leave at 18:28 now (was 18:40) for your 19:00 event.');
    expect(words.pushWords(PAYLOADS[1], now).body).toBe('An event you’re going to moved to Fri 20:00.');
    expect(words.pushWords(PAYLOADS[7], now).url).toBe('/sources/src%2Fx');
  });

  it('still shows something for an unknown or broken payload', () => {
    const { words } = loadWorker();
    expect(words.pushWords({ kind: 'weekly_digest' }, now)).toEqual({ title: 'Calendula', body: 'Something changed. Open Calendula to see it.', url: '/overview' });
    expect(words.pushWords(null, now).url).toBe('/overview');
  });

  it('turns a push into a notification with the target page', async () => {
    const w = loadWorker();
    await w.run('push', { data: { json: () => PAYLOADS[5] } });
    expect(w.shown[0]!.title).toBe('Calendula needs you');
    expect(w.shown[0]!.opts.body).toBe('The sender account needs reconnecting.');
    expect(w.shown[0]!.opts.data.url).toBe('/settings');
    expect(w.shown[0]!.opts.tag).toBe('health:n1');
    expect(w.shown[0]!.opts.icon).toBe('/icons/geisha-girl-192.png');
    await w.run('push', { data: { json: () => { throw new SyntaxError('bad'); } } });
    expect(w.shown[1]!.title).toBe('Calendula');
  });

  it('focuses an open window and sends it to the page, or opens one', async () => {
    const w = loadWorker();
    const notification = { close: () => undefined, data: { url: '/travel' } };
    await w.run('notificationclick', { notification });
    expect(w.opened).toEqual(['/travel']);
    const posted: unknown[] = [];
    const win = { url: 'https://cal.example/overview', focus: async () => win, postMessage: (m: unknown) => posted.push(m) };
    w.self.clients.windows.push(win);
    await w.run('notificationclick', { notification: { ...notification, data: { url: '//evil.example/' } } });
    expect(posted).toEqual([{ type: 'calendula:navigate', url: '/overview' }]);
    await w.run('notificationclick', { notification: { ...notification, data: { url: '/\\evil.example/' } } });
    expect(posted[1]).toEqual({ type: 'calendula:navigate', url: '/overview' });
  });

  it('words unknown and broken payloads like src/wording too', () => {
    const { words } = loadWorker();
    const odd = [
      { kind: 'needs_you' },
      { kind: 'health', problem: 'travel_calendar_unreadable', needs_you_id: 'n9' },
      { kind: 'leave_time_changed', event_start: 'soon', old_leave: '', new_leave: iso(0, 18) },
      { kind: 'going_changed', change: 'moved' },
      null,
    ] as unknown as PushPayload[];
    for (const p of odd) expect(pushWords(p, now)).toEqual(words.pushWords(p, now));
    expect(pushWords(odd[1]!, now).body).toBe('Something needs a look.');
  });

  it('never caches the API, sign-in or the manifest', () => {
    const { bypass } = loadWorker();
    expect(['/api/v1/status', '/auth/google/start', '/manifest.webmanifest', '/sw.js'].every(bypass)).toBe(true);
    expect(['/', '/settings', '/assets/index-abc.js', '/icons/nova-192.png', '/apiary'].some(bypass)).toBe(false);
  });
});
