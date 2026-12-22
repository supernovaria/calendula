/**
 * The service worker (public/sw.js, scope /): push notifications, where a tap on one goes,
 * and the app shell for offline start. Registered at start-up in built apps; in the dev
 * server only when push is switched on (it would otherwise cache dev responses).
 */
import { effect } from '@preact/signals';
import { navigate } from './router';
import { theme } from '../theme/appearance';
import { demo } from '../lib/demo';

const SW_URL = '/sw.js';
let registering: Promise<ServiceWorkerRegistration> | null = null;

/** The registration, registering it first if needed (resolves once it's active). */
export function ensureServiceWorker(): Promise<ServiceWorkerRegistration> {
  if (demo) return Promise.reject(new Error('no service worker in the demo'));
  // A failed try isn't kept: the next call (e.g. turning alerts on once back online) tries again.
  registering ??= navigator.serviceWorker.register(SW_URL, { scope: '/' })
    .then(() => navigator.serviceWorker.ready)
    .catch((e: unknown) => { registering = null; throw e; });
  return registering;
}

/** A same-origin path from a notification's url ('/sources/x'), or null for anything else ('//evil', '/\\evil'). */
export function sameOriginPath(raw: unknown, origin: string): string | null {
  if (typeof raw !== 'string' || !raw.startsWith('/')) return null;
  try {
    const u = new URL(raw, origin);
    return u.origin === origin ? u.pathname : null;
  } catch {
    return null;
  }
}

let started = false;

export function startServiceWorker(): void {
  if (started || demo || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  started = true;

  // A tap on a notification while the app is open: the worker focuses this window and asks it to go there.
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
    const m = e.data as { type?: string; url?: string } | null;
    const p = m?.type === 'calendula:navigate' ? sameOriginPath(m.url, location.origin) : null;
    if (p) navigate(p);
  });

  const tell = (reg: ServiceWorkerRegistration) =>
    effect(() => { reg.active?.postMessage({ type: 'calendula:theme', theme: theme.value }); });

  if (import.meta.env.PROD) {
    const go = () => { ensureServiceWorker().then(tell).catch((err: unknown) => console.warn('[sw] registration failed', err)); };
    if (document.readyState === 'complete') go();
    else window.addEventListener('load', go, { once: true });
  } else {
    // Dev: keep a worker registered earlier (for push) informed of the theme.
    void navigator.serviceWorker.getRegistration('/').then((reg) => { if (reg) tell(reg); });
  }
}
