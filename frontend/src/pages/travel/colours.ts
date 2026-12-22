/**
 * Travel-calendar colours. The colour applies to the app-made Travel calendars (calendarList
 * colorRgbFormat, backend travel/run.ts colourJob), never to single events, so any hex works;
 * Google's 24 calendar colours are offered as presets (UI-SPEC 4.3).
 */

export interface Preset { hex: string; name: string }

/** Google Calendar's calendar palette, in its picker's order. */
export const GOOGLE_PALETTE: Preset[] = [
  { hex: '#ad1457', name: 'Radicchio' }, { hex: '#f4511e', name: 'Tangerine' }, { hex: '#e4c441', name: 'Citron' },
  { hex: '#0b8043', name: 'Basil' }, { hex: '#3f51b5', name: 'Blueberry' }, { hex: '#8e24aa', name: 'Grape' },
  { hex: '#d81b60', name: 'Cherry blossom' }, { hex: '#ef6c00', name: 'Pumpkin' }, { hex: '#c0ca33', name: 'Avocado' },
  { hex: '#009688', name: 'Eucalyptus' }, { hex: '#7986cb', name: 'Lavender' }, { hex: '#795548', name: 'Cocoa' },
  { hex: '#d50000', name: 'Tomato' }, { hex: '#f09300', name: 'Mango' }, { hex: '#7cb342', name: 'Pistachio' },
  { hex: '#039be5', name: 'Peacock' }, { hex: '#b39ddb', name: 'Wisteria' }, { hex: '#616161', name: 'Graphite' },
  { hex: '#e67c73', name: 'Flamingo' }, { hex: '#f6bf26', name: 'Banana' }, { hex: '#33b679', name: 'Sage' },
  { hex: '#4285f4', name: 'Cobalt' }, { hex: '#9e69af', name: 'Amethyst' }, { hex: '#a79b8e', name: 'Birch' },
];

/** What Google shows for the Travel calendar before a colour is set (Peacock-ish default). */
export const FALLBACK_COLOUR = '#039be5';

/** "#AbC", "abc123", " #abc123 " → "#aabbcc" / "#abc123"; anything else → null. */
export function normalizeHex(input: string): string | null {
  const s = input.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(s)) return `#${s}`;
  if (/^[0-9a-f]{3}$/.test(s)) return `#${s.split('').map((c) => c + c).join('')}`;
  return null;
}

export function presetName(hex: string | null): string | null {
  if (!hex) return null;
  return GOOGLE_PALETTE.find((p) => p.hex === hex.toLowerCase())?.name ?? null;
}

/** Black or white text, whichever reads better: the same rule the backend sends to Google (travel/run.ts readableOn). */
export function readableOn(hex: string): '#000000' | '#ffffff' {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#000000' : '#ffffff';
}
