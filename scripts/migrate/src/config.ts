import { existsSync, readFileSync } from 'node:fs';
import { monthWindow } from './time';
import type { CopyRule, SourceCalendar } from './types';

export interface RawConfig {
  timeZone: string;
  excludeSeriesTitles: string[];
  calendars: { key: string; oldId: string; target: string; rule: CopyRule; month?: string }[];
  writesPerSecond: number;
  verifySampleSize: number;
  hugeDescriptionChars: number;
}

export interface Config extends Omit<RawConfig, 'calendars'> {
  sources: SourceCalendar[];
}

export function parseConfig(raw: RawConfig): Config {
  const sources = raw.calendars.map((c): SourceCalendar => {
    const s: SourceCalendar = { key: c.key, oldId: c.oldId, target: c.target === 'primary' ? { primary: true } : { name: c.target }, rule: c.rule };
    if (c.rule === 'window') {
      const m = /^(\d{4})-(\d{2})$/.exec(c.month ?? '');
      if (!m) throw new Error(`Calendar ${c.key}: rule "window" needs "month": "YYYY-MM"`);
      s.window = monthWindow(Number(m[1]), Number(m[2]), raw.timeZone);
    }
    return s;
  });
  const keys = new Set(sources.map((s) => s.key));
  if (keys.size !== sources.length) throw new Error('Calendar keys in the config must be unique');
  return { ...raw, sources };
}

export function loadConfig(path: string): Config {
  return parseConfig(JSON.parse(readFileSync(path, 'utf8')) as RawConfig);
}

export const ENV_KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'OLD_ACCOUNT_EMAIL', 'NEW_ACCOUNT_EMAIL', 'MIGRATE_TOKEN_KEY'] as const;

/** Minimal .env reader (KEY=value, # comments, optional quotes). Existing process env wins. */
export function loadEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith('#')) continue;
    let v = m[2]!;
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]!] = v;
  }
  for (const k of ENV_KEYS) {
    const v = process.env[k];
    if (v) out[k] = v;
  }
  return out;
}
