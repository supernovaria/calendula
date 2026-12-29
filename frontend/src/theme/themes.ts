/**
 * The colour themes (UI-DESIGN 3 and 4). One source of truth: the build script reads this
 * table to write the theme CSS, the mark's gradients and the PWA icons; the app reads it
 * for names and the theme picker.
 */

/** Slugs as the backend stores them (GET/PATCH /api/v1/appearance) and as the icon files are named. */
export const THEME_IDS = ['nova', 'geisha-girl', 'pink-surprise', 'sunset-buff', 'citrus-cocktail', 'greenheart-orange', 'snow-princess-slate'] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export const DEFAULT_THEME: ThemeId = 'geisha-girl';

export type Mode = 'auto' | 'light' | 'dark';
export type ResolvedMode = 'light' | 'dark';
export const MODES: Mode[] = ['auto', 'light', 'dark'];

export interface ThemeDef {
  id: ThemeId;
  name: string;
  /**
   * `warn` marks what needs you (an unfinished event, an account to reconnect). It must stand
   * out from the accent: amber for red and pink, the marigold's orange for green, and the
   * opposite side of the wheel for the orange and yellow themes.
   */
  light: { fill: string; ink: string; on: string; warn: string };
  /** In dark mode ink = fill. */
  dark: { fill: string; on: string; warn: string };
  mark: {
    /** The real flower's base colour (start of the gradient). */
    base: string;
    centre: string;
    /** Exceptions to the default gradient (UI-DESIGN 4). */
    petal?: string; // a fixed petal colour instead of the theme fill (Snow Princess: ivory)
    hold?: number; // base colour held until this offset
    reach?: number; // theme colour reached at this offset (default 0.56)
    edgeLight?: string; // separator colour on light backgrounds instead of the background
  };
}

export const THEMES: Record<ThemeId, ThemeDef> = {
  nova: {
    id: 'nova', name: 'Nova',
    light: { fill: '#F59113', ink: '#A85200', on: '#1f1300', warn: '#1f5fae' },
    dark: { fill: '#FF8A3D', on: '#140b05', warn: '#7db8ff' },
    mark: { base: '#F7941D', centre: '#A9470C' },
  },
  'geisha-girl': {
    id: 'geisha-girl', name: 'Geisha Girl',
    light: { fill: '#BE2A2E', ink: '#BE2A2E', on: '#ffffff', warn: '#9a6200' },
    dark: { fill: '#F0542F', on: '#140806', warn: '#f2be4a' },
    mark: { base: '#E4471B', centre: '#7E2410' },
  },
  'pink-surprise': {
    id: 'pink-surprise', name: 'Pink Surprise',
    light: { fill: '#D6577A', ink: '#A63A5E', on: '#1f0a12', warn: '#9a6200' },
    dark: { fill: '#EC8FA0', on: '#1a0d10', warn: '#f2be4a' },
    mark: { base: '#F2B54A', centre: '#C8642E' },
  },
  'sunset-buff': {
    id: 'sunset-buff', name: 'Sunset Buff',
    light: { fill: '#E9A26C', ink: '#8C4B1E', on: '#2a1606', warn: '#1d6678' },
    dark: { fill: '#F6C59A', on: '#1c1208', warn: '#7fcfe0' },
    mark: { base: '#F6C08E', centre: '#93412A' },
  },
  'citrus-cocktail': {
    id: 'citrus-cocktail', name: 'Citrus Cocktail',
    light: { fill: '#E6B400', ink: '#7F6300', on: '#1a1500', warn: '#5a4bc0' },
    dark: { fill: '#F7D231', on: '#141100', warn: '#b3a8ff' },
    mark: { base: '#F59E1B', centre: '#B8650C' },
  },
  'greenheart-orange': {
    id: 'greenheart-orange', name: 'Greenheart Orange',
    light: { fill: '#4E7F1E', ink: '#447019', on: '#ffffff', warn: '#b04a00' },
    dark: { fill: '#B8D65A', on: '#111a05', warn: '#ff9f45' },
    mark: { base: '#F28A1C', centre: '#A9C83C', hold: 0.45, reach: 0.85 },
  },
  'snow-princess-slate': {
    id: 'snow-princess-slate', name: 'Snow Princess & Slate',
    light: { fill: '#4A5363', ink: '#4A5363', on: '#ffffff', warn: '#a14b00' },
    dark: { fill: '#E8E4D8', on: '#141414', warn: '#f0a24a' },
    mark: { base: '#EFDD8E', centre: '#3D3326', petal: '#F8F4E8', edgeLight: '#d8d0b4' },
  },
};

/** Neutrals (UI-DESIGN 3). */
export const NEUTRALS = {
  light: { bg: '#f6f6f7', surface: '#ffffff', surface2: '#f4f4f6', line: '#e6e6e9', text: '#18181b', dim: '#6b6b73', faint: '#9a9aa2' },
  dark: { bg: '#0d0d0f', surface: '#161618', surface2: '#1c1c1f', line: '#27272b', text: '#ececef', dim: '#8e8e96', faint: '#66666e' },
} as const;

export function isThemeId(v: unknown): v is ThemeId {
  return typeof v === 'string' && (THEME_IDS as readonly string[]).includes(v);
}

export function isMode(v: unknown): v is Mode {
  return v === 'auto' || v === 'light' || v === 'dark';
}

export function fillOf(theme: ThemeId, mode: ResolvedMode): string {
  return THEMES[theme][mode].fill;
}

export function inkOf(theme: ThemeId, mode: ResolvedMode): string {
  return mode === 'light' ? THEMES[theme].light.ink : THEMES[theme].dark.fill;
}
