/**
 * A tiny OKLab / OKLCH helper (no colour library). Used by the build script for the
 * theme P3 variants and the mark's gradient stops, and by tests for contrast checks.
 * Formulas: Björn Ottosson, "A perceptual color space for image processing" (2020).
 */

export type RGB = [number, number, number]; // linear or gamma-encoded, 0..1
export interface OKLCH { l: number; c: number; h: number }

export function hexToRgb(hex: string): RGB {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`bad hex: ${hex}`);
  const n = parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex(rgb: RGB): string {
  return '#' + rgb.map((v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0')).join('');
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** sRGB and Display P3 share this transfer function. */
const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGamma = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.sign(v) * Math.abs(v) ** (1 / 2.4) - 0.055);

function linearSrgbToOklab([r, g, b]: RGB): RGB {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinearSrgb([L, a, b]: RGB): RGB {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** Linear sRGB → linear Display P3 (both D65). */
function linearSrgbToP3([r, g, b]: RGB): RGB {
  return [
    0.8224621209 * r + 0.1775378791 * g,
    0.0331941989 * r + 0.9668058011 * g,
    0.0170826307 * r + 0.0723974407 * g + 0.9105199286 * b,
  ];
}

export function hexToOklch(hex: string): OKLCH {
  const [L, a, b] = linearSrgbToOklab(hexToRgb(hex).map(toLinear) as RGB);
  const c = Math.hypot(a, b);
  let h = (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c, h };
}

function oklchToLab({ l, c, h }: OKLCH): RGB {
  const r = (h * Math.PI) / 180;
  return [l, c * Math.cos(r), c * Math.sin(r)];
}

const EPS = 1e-4;
const inGamut = (rgb: RGB) => rgb.every((v) => v >= -EPS && v <= 1 + EPS);

/** OKLCH → linear sRGB (may be out of gamut). */
function oklchToLinearSrgb(c: OKLCH): RGB {
  return oklabToLinearSrgb(oklchToLab(c));
}

/** Lowers chroma (keeping lightness and hue) until the colour fits the gamut. */
function clipChroma(c: OKLCH, fits: (x: OKLCH) => boolean): OKLCH {
  if (fits(c)) return c;
  let lo = 0;
  let hi = c.c;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (fits({ ...c, c: mid })) lo = mid;
    else hi = mid;
  }
  return { ...c, c: lo };
}

export function oklchToHex(c: OKLCH): string {
  const clipped = clipChroma(c, (x) => inGamut(oklchToLinearSrgb(x)));
  return rgbToHex(oklchToLinearSrgb(clipped).map(toGamma) as RGB);
}

/** `color(display-p3 r g b)` for an OKLCH colour, chroma clipped to P3. */
export function oklchToP3(c: OKLCH): string {
  const p3 = (x: OKLCH) => linearSrgbToP3(oklchToLinearSrgb(x));
  const clipped = clipChroma(c, (x) => inGamut(p3(x)));
  const [r, g, b] = p3(clipped).map((v) => clamp01(toGamma(v)));
  const f = (v: number) => v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  return `color(display-p3 ${f(r!)} ${f(g!)} ${f(b!)})`;
}

/** Same hue and lightness, chroma raised by `factor`, clipped to P3 (UI-DESIGN 3, wide colour). */
export function p3Boost(hex: string, factor = 1.12): string {
  const c = hexToOklch(hex);
  return oklchToP3({ ...c, c: c.c * factor });
}

/** Interpolates in OKLCH along the shorter hue arc; t in 0..1. Result clipped to sRGB. */
export function mixOklch(fromHex: string, toHex: string, t: number): string {
  const a = hexToOklch(fromHex);
  const b = hexToOklch(toHex);
  // A near-grey end has no meaningful hue: borrow the other end's.
  const ha = a.c < 0.02 ? b.h : a.h;
  const hb = b.c < 0.02 ? a.h : b.h;
  let dh = hb - ha;
  if (dh > 180) dh -= 360;
  if (dh < -180) dh += 360;
  return oklchToHex({ l: a.l + (b.l - a.l) * t, c: a.c + (b.c - a.c) * t, h: (ha + dh * t + 360) % 360 });
}

/** WCAG 2 relative luminance and contrast ratio. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as RGB;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** `#rrggbb` + alpha (0..1) → `#rrggbbaa`. */
export function withAlpha(hex: string, alpha: number): string {
  return hex.toLowerCase() + Math.round(clamp01(alpha) * 255).toString(16).padStart(2, '0');
}
