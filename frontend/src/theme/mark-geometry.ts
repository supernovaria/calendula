/**
 * The Calendula mark (M1s): a port of `design('M1s')` (side view, `VIEWS[True]`) from
 * docs/design/reference/gen_mark.py. 16 notched, cupped petals, each slightly behind
 * the next all the way round (the first petal's left half is redrawn on top to close the
 * ring), seen from the side at an angle, with a big round centre. viewBox 0 0 100 100.
 * Only the build script runs this; the app imports the generated path data.
 */
import { mixOklch } from '../lib/color';
import type { ResolvedMode, ThemeDef } from './themes';

type P = [number, number];
type Seg = ['C', P, P, P, P] | ['Q', P, P, P];

// Unit petal outline: base (0,0), tip near (0,-1), half-width 1, slight notch at the tip.
const SEGS: Seg[] = [
  ['C', [0, 0], [-0.45, -0.2], [-1, -0.5], [-0.88, -0.82]],
  ['Q', [-0.88, -0.82], [-0.55, -1.08], [0, -0.97]],
  ['Q', [0, -0.97], [0.55, -1.08], [0.88, -0.82]],
  ['C', [0.88, -0.82], [1, -0.5], [0.45, -0.2], [0, 0]],
];

function bez(seg: Seg, t: number): P {
  if (seg[0] === 'C') {
    const [, p0, p1, p2, p3] = seg;
    const a = (1 - t) ** 3, b = 3 * (1 - t) ** 2 * t, c = 3 * (1 - t) * t * t, d = t ** 3;
    return [a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]];
  }
  const [, p0, p1, p2] = seg;
  const a = (1 - t) ** 2, b = 2 * (1 - t) * t, c = t * t;
  return [a * p0[0] + b * p1[0] + c * p2[0], a * p0[1] + b * p1[1] + c * p2[1]];
}

const UNIT: P[] = [];
for (const seg of SEGS) {
  const n = seg[0] === 'C' ? 8 : 4;
  for (let k = 0; k < n; k++) UNIT.push(bez(seg, k / n));
}

// gen_mark.py's VIEWS: the side view (M1s, the app's mark) and the mild front view (M1, the first mark,
// still used for the demo's sprouting calendulas).
export type MarkView = 'side' | 'front';
const VIEWS: Record<MarkView, { tilt: number; kk: number; view: number }> = {
  side: { tilt: 0.74, kk: 0.42, view: -35 }, // VIEWS[True]
  front: { tilt: 0.9, kk: 0.14, view: 0 }, // VIEWS['mild']
};
let TILT = VIEWS.side.tilt;
let KK = VIEWS.side.kk;
let VIEW = VIEWS.side.view;

function rot2(p: P, deg: number): P {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  return [c * p[0] - s * p[1], s * p[0] + c * p[1]];
}

function project(x: number, y: number, z: number): P {
  const p = 1 + KK * (y / 44);
  return rot2([x * p, (y * TILT - z * Math.sqrt(1 - TILT * TILT)) * p], VIEW);
}

function petal(theta: number, L: number, hw: number, r0: number, lift: number): P[] {
  const th = (theta * Math.PI) / 180;
  const d: P = [Math.sin(th), -Math.cos(th)];
  const t: P = [Math.cos(th), Math.sin(th)];
  return UNIT.map(([u, v]) => {
    const rr = r0 + -v * L;
    const x = d[0] * rr + t[0] * u * hw;
    const y = d[1] * rr + t[1] * u * hw;
    const z = lift * L * (-v) ** 2; // cupped: tips rise out of the plane
    return project(x, y, z);
  });
}

function disk(r: number, n = 40): P[] {
  const out: P[] = [];
  for (let i = 0; i < n; i++) out.push(project(r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), 0));
  return out;
}

type Role = 'p' | 'h' | 'c';

function design(): Array<{ pts: P[]; role: Role; edge: P[] | null }> {
  const out: Array<{ pts: P[]; role: Role; edge: P[] | null }> = [];
  const n = 16, L = 40, hw = 8.2;
  for (let i = 0; i < n; i++) out.push({ pts: petal((i * 360) / n, L, hw, 5, 0.32), role: 'p', edge: null });
  const first = petal(0, L, hw, 5, 0.32);
  const half = first.filter((_, i) => UNIT[i]![0] <= 0.001);
  out.push({ pts: [...half, project(0, -5, 0)], role: 'h', edge: half });
  out.push({ pts: disk(12), role: 'c', edge: null });
  return out;
}

function fit(shapes: Array<{ pts: P[] }>, box = 100, margin = 4) {
  const pts = shapes.flatMap((s) => s.pts);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sc = (box - 2 * margin) / Math.max(x1 - x0, y1 - y0);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return { T: (p: P): P => [box / 2 + (p[0] - cx) * sc, box / 2 + (p[1] - cy) * sc], sc };
}

/** Python's '%.1f' with trailing zeros stripped. */
function f(v: number): string {
  let s = v.toFixed(1);
  if (s === '-0.0') s = '0.0';
  return s.replace(/0+$/, '').replace(/\.$/, '');
}

const poly = (pts: P[]) => 'M' + pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L') + 'Z';
const line = (pts: P[]) => 'M' + pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L');

export interface MarkGeometry {
  /** One closed path per petal, back to front. */
  petals: string[];
  /** The first petal's left half, redrawn on top, and its open edge line. */
  half: string;
  halfEdge: string;
  centre: string;
  /** The radial gradient, squashed and turned with the flower (SVG gradientTransform). */
  gradient: { cx: number; cy: number; r: number; transform: string };
}

export function markGeometry(view: MarkView = 'side'): MarkGeometry {
  ({ tilt: TILT, kk: KK, view: VIEW } = VIEWS[view]);
  const shapes = design();
  const { T, sc } = fit(shapes);
  const c = T(project(0, 0, 0));
  const petals: string[] = [];
  let half = '', halfEdge = '', centre = '';
  for (const s of shapes) {
    const d = poly(s.pts.map(T));
    if (s.role === 'p') petals.push(d);
    else if (s.role === 'h') {
      half = d;
      halfEdge = line(s.edge!.map(T));
    } else centre = d;
  }
  const round1 = (v: number) => Number(f(v));
  const cx = round1(c[0]), cy = round1(c[1]);
  // The front view (M1) had a plain round gradient.
  const transform = view === 'front' ? '' : `translate(${cx} ${cy}) rotate(${VIEW}) scale(1 ${TILT}) translate(${-cx} ${-cy})`;
  return { petals, half, halfEdge, centre, gradient: { cx, cy, r: round1(46 * sc), transform } };
}

export interface MarkColours {
  stops: Array<{ offset: number; color: string }>;
  centre: string;
  /** Separator colour override on this mode, or null for the background colour. */
  edge: string | null;
}

/**
 * Radial gradient from the flower's real base colour to the theme fill (UI-DESIGN 4):
 * 0.20 base, 0.56 fill, 1.0 fill, with OKLCH stops in between so nothing goes muddy.
 * Greenheart holds the orange to 0.45 and reaches the green at 0.85; Snow Princess is
 * ivory in both modes.
 */
export function markColours(t: ThemeDef, mode: ResolvedMode, steps = 4): MarkColours {
  const m = t.mark;
  const end = m.petal ?? t[mode].fill;
  const start = m.hold ?? 0.2;
  const reach = m.reach ?? 0.56;
  const stops: Array<{ offset: number; color: string }> = [{ offset: 0.2, color: m.base.toLowerCase() }];
  if (start > 0.2) stops.push({ offset: start, color: m.base.toLowerCase() });
  for (let i = 1; i < steps; i++) {
    const k = i / steps;
    stops.push({ offset: round3(start + (reach - start) * k), color: mixOklch(m.base, end, k) });
  }
  stops.push({ offset: reach, color: end.toLowerCase() });
  stops.push({ offset: 1, color: end.toLowerCase() });
  return { stops, centre: m.centre.toLowerCase(), edge: mode === 'light' && m.edgeLight ? m.edgeLight : null };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** A standalone SVG of the mark, for icons (separators drawn in `sep`). */
export function markSvg(g: MarkGeometry, c: MarkColours, sep: string, opts: { size: number; inset?: number; bg?: string; bgRadius?: number } ): string {
  const { size } = opts;
  const inset = opts.inset ?? 0; // fraction of the size left empty on each side
  const scale = (size * (1 - 2 * inset)) / 100;
  const off = size * inset;
  const stops = c.stops.map((s) => `<stop offset="${s.offset}" stop-color="${s.color}"/>`).join('');
  const sepC = c.edge ?? sep;
  const body = [
    ...g.petals.map((d) => `<path d="${d}" fill="url(#g)" stroke="${sepC}" stroke-width="2" stroke-linejoin="round"/>`),
    `<path d="${g.half}" fill="url(#g)"/>`,
    `<path d="${g.halfEdge}" fill="none" stroke="${sepC}" stroke-width="2" stroke-linejoin="round"/>`,
    `<path d="${g.centre}" fill="${c.centre}" stroke="${sepC}" stroke-width="2" stroke-linejoin="round"/>`,
  ].join('');
  const bg = opts.bg
    ? `<rect width="${size}" height="${size}" rx="${opts.bgRadius ?? 0}" fill="${opts.bg}"/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`
    + `<defs><radialGradient id="g" gradientUnits="userSpaceOnUse" cx="${g.gradient.cx}" cy="${g.gradient.cy}" r="${g.gradient.r}" gradientTransform="${g.gradient.transform}">${stops}</radialGradient></defs>`
    + bg + `<g transform="translate(${off} ${off}) scale(${scale})">${body}</g></svg>`;
}

/** The mark on nothing, for the browser tab: the gaps between the petals are cut out, so any tab colour shows through. */
export function markSvgClear(g: MarkGeometry, c: MarkColours, size: number): string {
  if (c.edge) return markSvg(g, c, c.edge, { size });
  const line = 'stroke-width="2" stroke-linejoin="round"';
  const stops = c.stops.map((s) => `<stop offset="${s.offset}" stop-color="${s.color}"/>`).join('');
  // Bottom to top. What lies above a part is cut out of it, with its outline; `k` + n draws part n and all above it in black.
  const parts = [...g.petals.map((d) => ({ d, fill: 'url(#g)', edge: d })), { d: g.half, fill: 'url(#g)', edge: g.halfEdge }, { d: g.centre, fill: c.centre, edge: g.centre }];
  const defs = parts.map((p, i) => {
    const above = i + 1 < parts.length ? `<use href="#k${i + 1}"/>` : '';
    const edge = `<path d="${p.edge}" fill="none" stroke="#000" ${line}/>`;
    return `<g id="k${i}"><path d="${p.d}"/>${edge}${above}</g><mask id="m${i}" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><path d="M0 0h100v100H0z" fill="#fff"/>${edge}${above}</mask>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">`
    + `<defs><radialGradient id="g" gradientUnits="userSpaceOnUse" cx="${g.gradient.cx}" cy="${g.gradient.cy}" r="${g.gradient.r}" gradientTransform="${g.gradient.transform}">${stops}</radialGradient>${defs}</defs>`
    + `${parts.map((p, i) => `<path d="${p.d}" fill="${p.fill}" mask="url(#m${i})"/>`).join('')}</svg>`;
}
