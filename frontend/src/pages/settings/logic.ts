/**
 * Pure helpers for Settings: what this device can do with push, quiet hours in words,
 * the hold-to-confirm count, device rows. No DOM access here (tested in logic.test.ts).
 */
import type * as T from '../../api/types';
import { dayDiff, hhmm, monthDay } from '../../lib/time';

// ---- Push on this device ------------------------------------------------------------------

/** What the browser offers, read once from navigator/window (or faked in mock mode). */
export interface PushEnv {
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  permission: 'default' | 'granted' | 'denied';
  userAgent: string;
  maxTouchPoints: number;
  /** Running as an installed app (display-mode standalone, or iOS navigator.standalone). */
  standalone: boolean;
}

export type PushSupport =
  /** Can subscribe (permission may still need asking). */
  | { state: 'ready'; platform: Platform }
  /** The user blocked notifications for this site. */
  | { state: 'denied'; platform: Platform }
  /** iPhone/iPad in the browser: push only works from the Home Screen (iOS 16.4+). */
  | { state: 'ios-install'; platform: 'ios' }
  /** iPhone/iPad from the Home Screen, but too old for web push. */
  | { state: 'ios-old'; platform: 'ios' }
  /** This browser has no web push. */
  | { state: 'unsupported'; platform: Platform };

export type Platform = 'ios' | 'android' | 'desktop';

export function platformOf(ua: string, maxTouchPoints: number): Platform {
  // iPadOS 13+ reports itself as a Mac; touch points give it away.
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return 'desktop';
}

export function pushSupport(env: PushEnv): PushSupport {
  const platform = platformOf(env.userAgent, env.maxTouchPoints);
  const capable = env.hasServiceWorker && env.hasPushManager && env.hasNotification;
  if (platform === 'ios' && !capable) return env.standalone ? { state: 'ios-old', platform } : { state: 'ios-install', platform };
  if (!capable) return { state: 'unsupported', platform };
  if (env.permission === 'denied') return { state: 'denied', platform };
  return { state: 'ready', platform };
}

/** How to un-block notifications, per platform (shown when the permission is "denied"). */
export function deniedHelp(platform: Platform, standalone: boolean): string {
  switch (platform) {
    case 'ios': return 'Notifications are off for Calendula. Turn them on in the iPhone’s Settings › Notifications › Calendula, then come back here.';
    case 'android': return standalone
      ? 'Notifications are blocked for Calendula. Allow them in Android’s Settings › Apps › Calendula › Notifications, then come back here.'
      : 'Notifications are blocked for this site. Tap the icon left of the address › Permissions › Notifications, allow them, then come back here.';
    default: return 'Notifications are blocked for this site. Click the icon left of the address › Site settings › Notifications › Allow, then reload this page.';
  }
}

/** The VAPID public key (base64url) as PushManager.subscribe wants it. */
export function base64UrlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---- Quiet hours -----------------------------------------------------------------------------

export const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DEFAULT_QUIET = { from: '22:00', to: '07:00' } as const;

/**
 * "Alerts wait from 22:00 until 07:30, Europe/Berlin time." Quiet hours run in the installation's time zone
 * (the one set in Travel › Advanced), so it's always named.
 */
export function quietHoursText(q: { from: string; to: string } | null, tz: string): string {
  if (!q) return 'Alerts arrive at any time.';
  return tz ? `Alerts wait from ${q.from} until ${q.to}, ${tz.replace(/_/g, ' ')} time.` : `Alerts wait from ${q.from} until ${q.to}.`;
}

/** Validation for the two time fields; null when fine. */
export function quietHoursError(q: { from: string; to: string }): string | null {
  if (!HHMM_RE.test(q.from) || !HHMM_RE.test(q.to)) return 'Use a time like 22:00.';
  if (q.from === q.to) return 'Start and end can’t be the same time.';
  return null;
}

// ---- Hold to confirm -------------------------------------------------------------------------

export const HOLD_MS = 3000;

/** Whole seconds left while holding: 3, 2, 1 (never 0 while still holding). */
export function holdSecondsLeft(elapsedMs: number, totalMs = HOLD_MS): number {
  return Math.max(1, Math.ceil((totalMs - Math.max(0, elapsedMs)) / 1000));
}

// ---- Devices ---------------------------------------------------------------------------------

export function deviceName(device: string | null): string {
  if (!device || !device.trim()) return 'Unknown browser';
  return device.replace(/ on unknown$/, '');
}

/** "Active now" (within 5 min), "Active 14:05", "Active yesterday", "Active Dec 12". */
export function lastActiveText(ms: number, now: number = Date.now()): string {
  if (now - ms < 5 * 60_000) return 'Active now';
  const d = dayDiff(ms, now);
  if (d === 0) return `Active ${hhmm(ms)}`;
  if (d === -1) return 'Active yesterday';
  return `Active ${monthDay(ms, now)}`;
}

export function signedInText(ms: number, now: number = Date.now()): string {
  const d = dayDiff(ms, now);
  return d === 0 ? `signed in ${hhmm(ms)}` : d === -1 ? 'signed in yesterday' : `signed in ${monthDay(ms, now)}`;
}

// ---- Linking accounts ------------------------------------------------------------------------

/**
 * Which account an `?auth_error=` belongs to. The backend's redirect doesn't say, so the
 * page remembers the role it sent to Google; failing that, the one still marked reconnecting.
 */
export function authErrorRole(remembered: string | null, connections: Pick<T.Connection, 'role' | 'pending'>[]): T.ConnectionRole | null {
  if (remembered === 'main' || remembered === 'sender') return remembered;
  const waiting = connections.filter((c) => c.pending?.kind === 'reconnect');
  return waiting.length === 1 ? waiting[0]!.role : null;
}

// ---- Advanced --------------------------------------------------------------------------------

/** "due 14:09", "due now", "due Dec 24 09:00". */
export function dueText(ms: number, now: number = Date.now()): string {
  if (ms <= now + 30_000) return 'due now';
  const d = dayDiff(ms, now);
  if (d === 0) return `due ${hhmm(ms)}`;
  if (d === 1) return `due tomorrow ${hhmm(ms)}`;
  return `due ${monthDay(ms, now)} ${hhmm(ms)}`;
}

/** "2.1 s", "48 s", "3 min". */
export function durationText(ms: number): string {
  if (ms < 10_000) return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
  if (ms < 120_000) return `${Math.round(ms / 1000)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

/** 4120 → "4,120". */
export function count(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}
