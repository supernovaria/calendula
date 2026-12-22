/**
 * Theme and mode (Auto / Light / Dark). Applied as attributes on <html> (data-theme, and
 * data-mode resolved to light or dark), cached in localStorage so the next load paints
 * right away (public/theme-boot.js reads the same key), and kept in the backend's
 * appearance setting (GET/PATCH /api/v1/appearance) so every device and the PWA icon match.
 * An older backend without that endpoint (404) just leaves it device-local. In the demo
 * (lib/demo.ts) it stays in this browser: no load, no PATCH, not even to the mock.
 */
import { computed, effect, signal } from '@preact/signals';
import { api, isMissingEndpoint, MOCK_AVAILABLE, mockScenario } from '../api/client';
import { demo } from '../lib/demo';
import { DEFAULT_THEME, NEUTRALS, isMode, isThemeId, type Mode, type ResolvedMode, type ThemeId } from './themes';

export const STORAGE_KEY = 'calendula.appearance';

function readCache(): { theme: ThemeId; mode: Mode } {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as { theme?: unknown; mode?: unknown } | null;
    return { theme: isThemeId(v?.theme) ? v.theme : DEFAULT_THEME, mode: isMode(v?.mode) ? v.mode : 'auto' };
  } catch {
    return { theme: DEFAULT_THEME, mode: 'auto' };
  }
}

const cached = readCache();
export const theme = signal<ThemeId>(cached.theme);
export const mode = signal<Mode>(cached.mode);

const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
const systemDark = signal(media?.matches ?? false);
media?.addEventListener('change', (e) => { systemDark.value = e.matches; });

export const resolvedMode = computed<ResolvedMode>(() =>
  mode.value === 'dark' || (mode.value === 'auto' && systemDark.value) ? 'dark' : 'light');

/** Whether the backend stores the appearance (false: device-local only). */
export const appearanceSynced = signal<boolean | null>(null);
export const appearanceSaving = signal(false);
export const appearanceError = signal<unknown>(null);

let started = false;

/** Applies the appearance to the document and keeps the cache. Call once at start-up. */
export function startAppearance(): void {
  if (started) return;
  started = true;
  effect(() => {
    const t = theme.value;
    const m = resolvedMode.value;
    const root = document.documentElement;
    root.setAttribute('data-theme', t);
    root.setAttribute('data-mode', m);
    document.getElementById('favicon')?.setAttribute('href', `/icons/${t}-favicon.svg`);
    document.getElementById('touch-icon')?.setAttribute('href', `/icons/${t}-192.png`);
    // The browser bar follows the app's mode, not only the system's.
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute('content', NEUTRALS[m].bg);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme: t, mode: mode.value }));
    } catch {
      /* private mode: no cache, still applied */
    }
  });
}

/** Mock only: `?theme=<slug>&mode=<mode>` picks the appearance (for screenshots and demos). */
function mockOverride(): { theme?: ThemeId; mode?: Mode } | null {
  if (!MOCK_AVAILABLE || !mockScenario || typeof location === 'undefined') return null;
  const q = new URLSearchParams(location.search);
  const t = q.get('theme'), m = q.get('mode');
  if (!isThemeId(t) && !isMode(m)) return null;
  return { ...(isThemeId(t) ? { theme: t } : {}), ...(isMode(m) ? { mode: m } : {}) };
}

let seq = 0;

/** Loads the stored appearance from the backend; the backend wins over the local cache. */
export async function loadAppearance(): Promise<void> {
  if (demo) return;
  // A mock override applies at once and wins over the (possibly slow) backend answer, so the first paint
  // is already right (the `slow` scenario used to show the cached mode for seconds, or keep it).
  const override = mockOverride();
  if (override?.theme) theme.value = override.theme;
  if (override?.mode) mode.value = override.mode;
  const mine = ++seq;
  try {
    const a = await api.appearance();
    appearanceSynced.value = true;
    // A choice made while this loaded wins over it.
    if (mine === seq) {
      if (isThemeId(a.theme) && !override?.theme) theme.value = a.theme;
      if (isMode(a.mode) && !override?.mode) mode.value = a.mode;
    }
  } catch (e) {
    // Only a missing endpoint means "this device only"; a failed load leaves saving on.
    if (isMissingEndpoint(e)) appearanceSynced.value = false;
    else if (mine === seq) appearanceError.value = e;
  }
  if (override) await setAppearance(override);
}

/**
 * Changes the appearance at once, then stores it on the backend. Only the latest choice's answer
 * counts; if it fails, the previous appearance comes back with the error (the screen shows what's stored).
 */
export async function setAppearance(next: { theme?: ThemeId; mode?: Mode }): Promise<void> {
  const before = { theme: theme.value, mode: mode.value };
  if (next.theme) theme.value = next.theme;
  if (next.mode) mode.value = next.mode;
  if (demo || appearanceSynced.value === false) return;
  const mine = ++seq;
  appearanceSaving.value = true;
  appearanceError.value = null;
  try {
    const a = await api.patchAppearance(next);
    appearanceSynced.value = true;
    if (mine !== seq) return;
    if (isThemeId(a.theme)) theme.value = a.theme;
    if (isMode(a.mode)) mode.value = a.mode;
  } catch (e) {
    if (isMissingEndpoint(e)) { appearanceSynced.value = false; return; }
    if (mine !== seq) return;
    theme.value = before.theme;
    mode.value = before.mode;
    appearanceError.value = e;
  } finally {
    if (mine === seq) appearanceSaving.value = false;
  }
}
