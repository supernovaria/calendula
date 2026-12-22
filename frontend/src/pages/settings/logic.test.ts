import { describe, expect, it } from 'vitest';
import { authErrorRole, base64UrlToBytes, deniedHelp, dueText, holdSecondsLeft, lastActiveText, pushSupport, quietHoursError, quietHoursText, type PushEnv } from './logic';
import { authErrorText, pushTestText } from '../../wording';

const CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1';
const IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15';
const env = (over: Partial<PushEnv> = {}): PushEnv => ({
  hasServiceWorker: true, hasPushManager: true, hasNotification: true, permission: 'default',
  userAgent: CHROME_WIN, maxTouchPoints: 0, standalone: false, ...over,
});
const none = { hasServiceWorker: true, hasPushManager: false, hasNotification: false };

describe('push on this device', () => {
  it('tells ready, denied and unsupported apart', () => {
    expect(pushSupport(env())).toEqual({ state: 'ready', platform: 'desktop' });
    expect(pushSupport(env({ permission: 'denied' })).state).toBe('denied');
    expect(pushSupport(env({ hasPushManager: false })).state).toBe('unsupported');
  });
  it('explains iPhone and iPad: Home Screen first, iOS 16.4+', () => {
    expect(pushSupport(env({ userAgent: IPHONE, ...none }))).toEqual({ state: 'ios-install', platform: 'ios' });
    expect(pushSupport(env({ userAgent: IPHONE, ...none, standalone: true })).state).toBe('ios-old');
    expect(pushSupport(env({ userAgent: IPAD_AS_MAC, maxTouchPoints: 5, ...none })).state).toBe('ios-install');
    expect(pushSupport(env({ userAgent: IPHONE, standalone: true })).state).toBe('ready');
    expect(deniedHelp('ios', true)).toMatch(/Settings › Notifications › Calendula/);
  });
  it('decodes the VAPID key', () => {
    expect([...base64UrlToBytes('AQID_-8')]).toEqual([1, 2, 3, 255, 239]);
  });
  it('words the test result in place', () => {
    expect(pushTestText({ status: 'delivered', push_service_status: 201, detail_code: null })).toEqual({ ok: true, text: 'The push service took it (201). It should show up here in a few seconds.' });
    expect(pushTestText({ status: 'gone', push_service_status: 410, detail_code: 'subscription_expired' }).text).toMatch(/expired \(410\)/);
    expect(pushTestText({ status: 'network_error', push_service_status: 0, detail_code: 'network_error' }).ok).toBe(false);
  });
});

describe('quiet hours', () => {
  it('says when alerts wait, with the zone only when it differs', () => {
    expect(quietHoursText({ from: '22:00', to: '07:30' }, 'Europe/Berlin')).toBe('Alerts wait from 22:00 until 07:30, Europe/Berlin time.');
    expect(quietHoursText({ from: '22:00', to: '07:30' }, 'America/New_York')).toBe('Alerts wait from 22:00 until 07:30, America/New York time.');
    expect(quietHoursText(null, 'Europe/Berlin')).toBe('Alerts arrive at any time.');
  });
  it('refuses an empty window and malformed times', () => {
    expect(quietHoursError({ from: '22:00', to: '22:00' })).toMatch(/same time/);
    expect(quietHoursError({ from: '7:00', to: '22:00' })).toMatch(/22:00/);
    expect(quietHoursError({ from: '22:00', to: '07:00' })).toBeNull();
  });
});

describe('devices, holding, linking', () => {
  const now = new Date(2026, 11, 21, 14, 30).getTime();
  it('counts the hold down in whole seconds', () => {
    expect([0, 400, 1000, 1999, 2000, 2999, 3500].map((ms) => holdSecondsLeft(ms))).toEqual([3, 3, 2, 2, 1, 1, 1]);
  });
  it('words when a device was last active', () => {
    expect(lastActiveText(now - 60_000, now)).toBe('Active now');
    expect(lastActiveText(new Date(2026, 11, 21, 9, 5).getTime(), now)).toBe('Active 09:05');
    expect(lastActiveText(new Date(2026, 11, 20, 9, 5).getTime(), now)).toBe('Active yesterday');
    expect(lastActiveText(new Date(2026, 11, 12).getTime(), now)).toBe('Active Dec 12');
  });
  it('finds which account a sign-in error belongs to', () => {
    const conns = [{ role: 'main' as const, pending: null }, { role: 'sender' as const, pending: { kind: 'reconnect', since: 0 } }];
    expect(authErrorRole('main', conns)).toBe('main');
    expect(authErrorRole(null, conns)).toBe('sender');
    expect(authErrorRole(null, [{ role: 'main', pending: null }])).toBeNull();
    expect(authErrorText('same_account', 'sender')).toBe('That Google account is already linked as the main account. Pick a different one.');
    expect(authErrorText('different_account', 'main')).toBe('You signed in with a different Google account than the linked one.');
  });
  it('words when a job is due', () => {
    expect(dueText(now - 5000, now)).toBe('due now');
    expect(dueText(new Date(2026, 11, 21, 16, 0).getTime(), now)).toBe('due 16:00');
    expect(dueText(new Date(2026, 11, 22, 9, 0).getTime(), now)).toBe('due tomorrow 09:00');
  });
});
