import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// A minimal window: the client listens for pagehide/beforeunload/pageshow and navigates on a 401.
const listeners = new Map<string, ((e: unknown) => void)[]>();
const assign = vi.fn();
beforeAll(() => {
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    location: { search: '', assign },
  });
});
const fire = (type: string, e: unknown = {}) => listeners.get(type)?.forEach((fn) => fn(e));

/** Settles with 'pending' if `p` hasn't settled after a few ticks. */
async function outcome(p: Promise<unknown>): Promise<unknown> {
  return Promise.race([
    p.then((v) => ({ ok: v }), (e: unknown) => ({ err: e })),
    new Promise((r) => setTimeout(() => r('pending'), 20)),
  ]);
}

const load = () => import('./client');

afterEach(async () => {
  (await load()).resetLeavingForTests();
  vi.unstubAllGlobals();
  vi.stubGlobal('window', { addEventListener: () => {}, location: { search: '', assign } });
});

describe('request while the page is leaving', () => {
  it('reports a plain network failure as network_error', async () => {
    const { api, ApiError } = await load();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const r = (await outcome(api.status())) as { err: InstanceType<typeof ApiError> };
    expect(r.err).toBeInstanceOf(ApiError);
    expect(r.err.code).toBe('network_error');
  });

  it('a 401 swaps the app for the landing page and never settles', async () => {
    const { api } = await load();
    const { view } = await import('../lib/signin');
    view.value = { kind: 'app' };
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":{"code":"unauthorized"}}', { status: 401 })));
    expect(await outcome(api.me())).toBe('pending');
    expect(view.value).toEqual({ kind: 'landing', reason: { kind: 'not_signed_in' }, probe: false });
    expect(assign).not.toHaveBeenCalled();
  });

  it('never settles after pagehide or a recent beforeunload, or on an AbortError', async () => {
    const { api, isLeavingError, resetLeavingForTests } = await load();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    fire('pagehide');
    expect(await outcome(api.status())).toBe('pending');
    fire('pageshow', { persisted: true });
    expect(await outcome(api.status())).toMatchObject({ err: { code: 'network_error' } });

    fire('beforeunload');
    expect(await outcome(api.status())).toBe('pending');
    // A cancelled leave stops hushing errors after a few seconds.
    expect(isLeavingError(new TypeError('x'), Date.now() + 10_000)).toBe(false);
    resetLeavingForTests();

    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('aborted', 'AbortError'); }));
    expect(await outcome(api.status())).toBe('pending');
  });
});

describe('the demo never reaches the network', () => {
  afterEach(async () => { (await import('../lib/demo')).setDemoForTests(false); });

  it('answers from the mock backend, signs out by leaving the demo, and never calls fetch', async () => {
    const { api, mockOn, navigateAway, probeSession, signOut } = await load();
    const { setDemoForTests } = await import('../lib/demo');
    setDemoForTests(true);
    const fetchSpy = vi.fn(async () => { throw new Error('no network in the demo'); });
    vi.stubGlobal('fetch', fetchSpy);
    expect(mockOn()).toBe(true);

    const status = await api.status();
    expect(status).toBeTruthy();
    const { sources } = await api.sources();
    expect(sources.length).toBeGreaterThan(0);
    await api.patchAppearance({ mode: 'dark' }); // what a stray call would do: still the mock
    expect(() => navigateAway('https://accounts.google.com/o/oauth2/auth?x')).toThrow(/in_demo/);
    expect(await probeSession()).toBe(false);
    await signOut();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/');
  });
});
