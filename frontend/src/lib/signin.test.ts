import { describe, expect, it } from 'vitest';
import { isPublicPath, justSignedIn, RETURN_WINDOW_MS, startView, type StartFacts } from './signin';

const now = 1_800_000_000_000;
const facts = (f: Partial<StartFacts> = {}): StartFacts =>
  ({ demo: false, mock: false, authError: null, signedOut: false, knownSignedIn: false, signInAt: null, now, ...f });

describe('landing page or app on load', () => {
  it('shows a stranger the landing page and quietly checks for a session', () => {
    expect(startView(facts())).toEqual({ kind: 'landing', reason: null, probe: true });
  });
  it('starts the app at once when this browser had a session, just came back from Google, or the mock is on', () => {
    expect(startView(facts({ knownSignedIn: true }))).toEqual({ kind: 'app' });
    expect(startView(facts({ signInAt: now - 20_000 }))).toEqual({ kind: 'app' });
    expect(startView(facts({ mock: true }))).toEqual({ kind: 'app' });
  });
  it('always starts the demo as the app, whatever else is stored', () => {
    expect(startView(facts({ demo: true, authError: 'not_allowed', signedOut: true }))).toEqual({ kind: 'app' });
  });
  it('says why after a failed sign-in or signing out, without checking', () => {
    expect(startView(facts({ authError: 'not_allowed', knownSignedIn: true })))
      .toEqual({ kind: 'landing', reason: { kind: 'auth_error', code: 'not_allowed' }, probe: false });
    expect(startView(facts({ signedOut: true, knownSignedIn: true })))
      .toEqual({ kind: 'landing', reason: { kind: 'signed_out' }, probe: false });
    expect(startView(facts({ authError: '' })).kind).toBe('landing');
  });
  it('counts only a recent trip to Google as a return from sign-in', () => {
    expect(justSignedIn(null, now)).toBe(false);
    expect(justSignedIn(Number.NaN, now)).toBe(false);
    expect(justSignedIn(now - RETURN_WINDOW_MS, now)).toBe(false);
    expect(justSignedIn(now + 60_000, now)).toBe(false); // clock change
    expect(justSignedIn(now - RETURN_WINDOW_MS + 1, now)).toBe(true);
  });
  it('lets the help page be read signed out', () => {
    expect(isPublicPath('/travel/help')).toBe(true);
    expect(isPublicPath('/setup')).toBe(true);
    expect(isPublicPath('/travel')).toBe(false);
  });
});
