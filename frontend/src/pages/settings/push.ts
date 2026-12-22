/**
 * Push on this device: the browser side of UI-SPEC 5. Reads what the browser can do,
 * subscribes through the service worker (public/sw.js) with the backend's VAPID key and
 * tells the backend (POST/DELETE /push/subscriptions).
 *
 * Mock mode and the demo can't reach a real push service, so they simulate the browser: `&push=` picks
 * the starting state (denied, unsupported, ios, ios-old, on, gone) for screenshots.
 */
import { api, mockOn } from '../../api/client';
import { ensureServiceWorker } from '../../app/service-worker';
import { base64UrlToBytes, pushSupport, type PushEnv, type PushSupport } from './logic';

export interface Sub { endpoint: string; keys: { p256dh: string; auth: string } }

export class PermissionRefused extends Error {
  constructor(readonly permission: 'denied' | 'default') { super(`notification permission ${permission}`); }
}

export interface PushDevice {
  env(): PushEnv;
  support(): PushSupport;
  /** This device's current subscription, if any. */
  current(): Promise<Sub | null>;
  /** The current subscription if it was made with the server's key now; a stale one is dropped (null). */
  valid(): Promise<Sub | null>;
  /** Asks for permission if needed, subscribes and registers with the backend (undone here if that fails). */
  subscribe(): Promise<Sub>;
  /** Unsubscribes here, then tells the backend; returns the old endpoint. */
  unsubscribe(): Promise<string | null>;
  /** Drops the local subscription only (the backend already removed it). */
  forget(): Promise<void>;
}

function toSub(s: PushSubscription): Sub {
  const j = s.toJSON();
  return { endpoint: s.endpoint, keys: { p256dh: j.keys?.p256dh ?? '', auth: j.keys?.auth ?? '' } };
}

/** Whether a subscription was made with `key` (the server's VAPID key, base64url). */
function sameKey(s: PushSubscription, key: string): boolean {
  if (!s.options.applicationServerKey) return true;
  const old = new Uint8Array(s.options.applicationServerKey);
  const now = base64UrlToBytes(key);
  return old.length === now.length && old.every((b, i) => b === now[i]);
}

function realEnv(): PushEnv {
  const nav = navigator as Navigator & { standalone?: boolean };
  return {
    hasServiceWorker: 'serviceWorker' in navigator,
    hasPushManager: typeof window !== 'undefined' && 'PushManager' in window,
    hasNotification: typeof Notification !== 'undefined',
    permission: typeof Notification !== 'undefined' ? Notification.permission : 'default',
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    standalone: nav.standalone === true || (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches),
  };
}

async function localSub(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration('/');
  return (await reg?.pushManager.getSubscription()) ?? null;
}

const realDevice: PushDevice = {
  env: realEnv,
  support: () => pushSupport(realEnv()),
  async current() {
    const s = await localSub();
    return s ? toSub(s) : null;
  },
  async valid() {
    const s = await localSub();
    if (!s) return null;
    const { key } = await api.vapidKey();
    if (sameKey(s, key)) return toSub(s);
    await s.unsubscribe(); // made with the server's old key: it can't receive anything
    return null;
  },
  async subscribe() {
    if (Notification.permission !== 'granted') {
      const p = await Notification.requestPermission();
      if (p !== 'granted') throw new PermissionRefused(p);
    }
    const [{ key }, reg] = await Promise.all([api.vapidKey(), ensureServiceWorker()]);
    let s = await reg.pushManager.getSubscription();
    // A subscription made with another key (the server's key changed) can't be reused.
    if (s && !sameKey(s, key)) { await s.unsubscribe(); s = null; }
    const made = !s;
    s ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(key) });
    const sub = toSub(s);
    try {
      await api.subscribePush(sub);
    } catch (e) {
      // Not left half on: the next visit would otherwise register it without being asked.
      if (made) await s.unsubscribe().catch(() => false);
      throw e;
    }
    return sub;
  },
  async unsubscribe() {
    const s = await localSub();
    if (!s) return null;
    // Here first: if the backend then fails, it keeps a dead endpoint it drops on the next push (410).
    if (!(await s.unsubscribe())) throw new Error('the browser kept the subscription');
    await api.unsubscribePush(s.endpoint).catch((e: unknown) => { if ((e as { status?: number }).status !== 404) throw e; });
    return s.endpoint;
  },
  async forget() {
    await (await localSub())?.unsubscribe();
  },
};

// ---- Mock ------------------------------------------------------------------------------------

const MOCK_KEY = 'calendula.mock.push';

function mockDevice(): PushDevice {
  const q = new URLSearchParams(location.search);
  const start = q.get('push') ?? '';
  const ua = start.startsWith('ios') ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1' : navigator.userAgent;
  let permission: PushEnv['permission'] = start === 'denied' ? 'denied' : start === 'on' || start === 'gone' ? 'granted' : 'default';
  const read = (): Sub | null => { try { return JSON.parse(sessionStorage.getItem(MOCK_KEY) ?? 'null') as Sub | null; } catch { return null; } };
  const write = (s: Sub | null) => { try { if (s) sessionStorage.setItem(MOCK_KEY, JSON.stringify(s)); else sessionStorage.removeItem(MOCK_KEY); } catch { /* ignore */ } };
  if (start === 'on' || start === 'gone') write({ endpoint: `https://push.example/mock-${start === 'gone' ? 'gone' : 'device'}`, keys: { p256dh: 'p', auth: 'a' } });
  if (start === 'off') write(null);
  const env = (): PushEnv => ({
    hasServiceWorker: start !== 'unsupported' && start !== 'ios' && start !== 'ios-old',
    hasPushManager: start !== 'unsupported' && start !== 'ios' && start !== 'ios-old',
    hasNotification: start !== 'unsupported' && start !== 'ios' && start !== 'ios-old',
    permission, userAgent: ua, maxTouchPoints: 0, standalone: start === 'ios-old',
  });
  return {
    env,
    support: () => pushSupport(env()),
    current: async () => read(),
    valid: async () => read(),
    async subscribe() {
      permission = 'granted';
      const sub = read() ?? { endpoint: `https://push.example/mock-${Math.random().toString(36).slice(2, 8)}`, keys: { p256dh: 'p', auth: 'a' } };
      await api.subscribePush(sub);
      write(sub);
      return sub;
    },
    async unsubscribe() {
      const s = read();
      if (!s) return null;
      await api.unsubscribePush(s.endpoint).catch(() => undefined);
      write(null);
      return s.endpoint;
    },
    forget: async () => write(null),
  };
}

let device: PushDevice | null = null;
export function pushDevice(): PushDevice {
  device ??= mockOn() ? mockDevice() : realDevice;
  return device;
}
