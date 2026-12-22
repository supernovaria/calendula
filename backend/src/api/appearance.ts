import type { Sql } from '../brain/sql';
import { apiError, json, readBody } from './http';
import type { ApiContext } from './routes';
import type { Router } from './router';

/**
 * The UI's look (UI-DESIGN): a colour theme and light/dark mode, one row in the brain
 * (table `appearance`, core/0004). GET/PATCH /api/v1/appearance need a session like the
 * rest of /api/v1; the web app manifest is public and reveals only the theme and its colours.
 */
export const THEMES = [
  'nova', 'geisha-girl', 'pink-surprise', 'sunset-buff', 'citrus-cocktail', 'greenheart-orange', 'snow-princess-slate',
] as const;
export type Theme = (typeof THEMES)[number];
export const MODES = ['auto', 'light', 'dark'] as const;
export type Mode = (typeof MODES)[number];

export const DEFAULT_THEME: Theme = 'geisha-girl';
export const DEFAULT_MODE: Mode = 'auto';

/** Manifest colours from the frontend (the same for every theme); `auto` uses light. */
export const MANIFEST_COLORS: Record<'light' | 'dark', { theme_color: string; background_color: string }> = {
  light: { theme_color: '#f6f6f7', background_color: '#f6f6f7' },
  dark: { theme_color: '#0d0d0f', background_color: '#0d0d0f' },
};

export interface Appearance {
  theme: Theme;
  mode: Mode;
}

const isTheme = (v: unknown): v is Theme => typeof v === 'string' && (THEMES as readonly string[]).includes(v);
const isMode = (v: unknown): v is Mode => typeof v === 'string' && (MODES as readonly string[]).includes(v);

export function readAppearance(sql: Sql): Appearance {
  const row = sql.one<{ theme: string; mode: string }>('SELECT theme, mode FROM appearance WHERE id = 1');
  return {
    theme: isTheme(row?.theme) ? row.theme : DEFAULT_THEME,
    mode: isMode(row?.mode) ? row.mode : DEFAULT_MODE,
  };
}

export function appearanceRoutes(r: Router<ApiContext>): void {
  r.on('GET', '/api/v1/appearance', (_req, _p, { s }) => json(readAppearance(s.sql)));
  r.on('PATCH', '/api/v1/appearance', async (req, _p, { s }) => {
    const body = await readBody<Record<string, unknown>>(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError('invalid', 400, { field: 'body' });
    const next = readAppearance(s.sql);
    if (body.theme !== undefined) {
      if (!isTheme(body.theme)) return apiError('invalid', 400, { field: 'theme' });
      next.theme = body.theme;
    }
    if (body.mode !== undefined) {
      if (!isMode(body.mode)) return apiError('invalid', 400, { field: 'mode' });
      next.mode = body.mode;
    }
    s.sql.run(
      `INSERT INTO appearance (id, theme, mode, updated_at) VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET theme = excluded.theme, mode = excluded.mode, updated_at = excluded.updated_at`,
      next.theme, next.mode, s.now()
    );
    return json(next);
  });
}

/** GET /manifest.webmanifest, no session: name, icons for the current theme, its colours. */
export function manifestResponse(sql: Sql): Response {
  const { theme, mode } = readAppearance(sql);
  const colors = MANIFEST_COLORS[mode === 'dark' ? 'dark' : 'light'];
  const manifest = {
    name: 'Calendula',
    short_name: 'Calendula',
    start_url: '/overview',
    scope: '/',
    display: 'standalone',
    theme_color: colors.theme_color,
    background_color: colors.background_color,
    icons: [
      { src: `/icons/${theme}-192.png`, sizes: '192x192', type: 'image/png' },
      { src: `/icons/${theme}-512.png`, sizes: '512x512', type: 'image/png' },
      { src: `/icons/${theme}-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
  return new Response(JSON.stringify(manifest), {
    headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'max-age=300' },
  });
}
