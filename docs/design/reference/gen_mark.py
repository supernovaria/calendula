import math, os
D = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'project')

# unit petal outline: base (0,0), tip near (0,-1), half-width 1, slight notch at the tip
SEGS = [('C', (0, 0), (-.45, -.2), (-1, -.5), (-.88, -.82)),
        ('Q', (-.88, -.82), (-.55, -1.08), (0, -.97)),
        ('Q', (0, -.97), (.55, -1.08), (.88, -.82)),
        ('C', (.88, -.82), (1, -.5), (.45, -.2), (0, 0))]

def bez(seg, t):
    if seg[0] == 'C':
        _, p0, p1, p2, p3 = seg
        a, b, c, d = (1-t)**3, 3*(1-t)**2*t, 3*(1-t)*t*t, t**3
        return (a*p0[0]+b*p1[0]+c*p2[0]+d*p3[0], a*p0[1]+b*p1[1]+c*p2[1]+d*p3[1])
    _, p0, p1, p2 = seg
    a, b, c = (1-t)**2, 2*(1-t)*t, t*t
    return (a*p0[0]+b*p1[0]+c*p2[0], a*p0[1]+b*p1[1]+c*p2[1])

UNIT = []
for seg in SEGS:
    n = 8 if seg[0] == 'C' else 4
    for k in range(n):
        UNIT.append(bez(seg, k / n))

TILT, K, VIEW = 0.74, 0.42, -35
SQ = math.sqrt(1 - TILT * TILT)

def rot2(p, deg):
    r = math.radians(deg); c, s = math.cos(r), math.sin(r)
    return (c*p[0] - s*p[1], s*p[0] + c*p[1])

VIEWS = {True: (TILT, K, VIEW), 'mild': (0.9, 0.14, 0)}

def project(x, y, z, side):
    """plane point (x, y; y = toward the viewer in side view) lifted by z out of the plane."""
    if not side:
        return (x, y)
    tl, kk, vw = VIEWS[side]
    p = 1 + kk * (y / 44)
    return rot2((x * p, (y * tl - z * math.sqrt(1 - tl * tl)) * p), vw)

def petal(theta, L, hw, side, r0=0, lift=0):
    th = math.radians(theta)
    d = (math.sin(th), -math.cos(th))   # radial, 0 deg = up / far
    t = (math.cos(th), math.sin(th))    # tangent
    pts = []
    for u, v in UNIT:
        rr = r0 + (-v) * L               # v in [0,-1] -> along the petal
        x = d[0]*rr + t[0]*u*hw
        y = d[1]*rr + t[1]*u*hw
        z = lift * L * (-v) ** 2         # cupped: tips rise out of the plane
        pts.append(project(x, y, z, side))
    return pts

def disk(r, side, n=40):
    return [project(r*math.cos(2*math.pi*i/n), r*math.sin(2*math.pi*i/n), 0, side) for i in range(n)]

def depth(theta):
    return -math.cos(math.radians(theta))

def design(code):
    """returns list of (points, role, clip_points_or_None)"""
    out = []
    if code in ('M1', 'M1s'):
        side = True if code == 'M1s' else 'mild'
        n, L, hw = 16, 40, 8.2
        for i in range(n):
            out.append((petal(i * 360 / n, L, hw, side, r0=5, lift=.32), 'p', None))
        # close the ring: redraw the first petal's left half on top
        first = petal(0, L, hw, side, r0=5, lift=.32)
        half = [p for p, (u, v) in zip(first, UNIT) if u <= 0.001]
        out.append((half + [project(0, -5, 0, side)], 'h', half))
        out.append((disk(12, side), 'c', None))
    elif code == 'M4':
        n = 16
        order = sorted(range(n), key=lambda i: depth(i * 360 / n))
        for i in order:
            out.append((petal(i * 360 / n, 42, 7.4, True, r0=4, lift=.32), 'p', None))
        out.append((disk(11.5, True), 'c', None))
    return out

def fit(shapes, box=100, margin=4):
    pts = [p for s, _, _ in shapes for p in s]
    x0, x1 = min(p[0] for p in pts), max(p[0] for p in pts)
    y0, y1 = min(p[1] for p in pts), max(p[1] for p in pts)
    sc = (box - 2*margin) / max(x1 - x0, y1 - y0)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    return lambda p: (box/2 + (p[0]-cx)*sc, box/2 + (p[1]-cy)*sc), sc

def f(v): return ('%.1f' % v).rstrip('0').rstrip('.')
def poly(pts): return 'M' + 'L'.join(f(x) + ' ' + f(y) for x, y in pts) + 'Z'

def svg(code, col, size, uid, bg, mode='fill', stroke_col=None):
    shapes = design(code)
    T, sc = fit(shapes)
    side = 'mild' if code == 'M1' else True
    centre = T(project(0, 0, 0, side))
    body, defs = [], []
    if mode == 'fill' and col.get('grad'):
        g0, g1 = col['grad']
        if side is True:
            tf = f' gradientTransform="translate({f(centre[0])} {f(centre[1])}) rotate({VIEW}) scale(1 {TILT}) translate({f(-centre[0])} {f(-centre[1])})"'
        else:
            tf = ''
        defs.append(f'<radialGradient id="{uid}g" gradientUnits="userSpaceOnUse" cx="{f(centre[0])}" cy="{f(centre[1])}" r="{f(46*sc)}"{tf}><stop offset=".2" stop-color="{g0}"></stop><stop offset=".56" stop-color="{g1}"></stop><stop offset="1" stop-color="{g1}"></stop></radialGradient>')
        pf = f'url(#{uid}g)'
    else:
        pf = col.get('p') or col['grad'][1]
    for pts, role, edge in shapes:
        d = poly([T(p) for p in pts])
        if role == 'h':
            e = 'M' + 'L'.join(f(x) + ' ' + f(y) for x, y in (T(p) for p in edge))
            if mode == 'fill':
                body.append(f'<path d="{d}" fill="{pf}"></path><path d="{e}" fill="none" stroke="{col.get("sep", bg)}" stroke-width="2" stroke-linejoin="round"></path>')
            else:
                body.append(f'<path d="{d}" fill="{bg}"></path><path d="{e}" fill="none" stroke="{stroke_col}" stroke-width="3" stroke-linejoin="round"></path>')
            continue
        if mode == 'fill':
            fill = pf if role == 'p' else col['c']
            sep = col.get('sep', bg)
            body.append(f'<path d="{d}" fill="{fill}" stroke="{sep}" stroke-width="2" stroke-linejoin="round"></path>')
        else:
            body.append(f'<path d="{d}" fill="{bg}" stroke="{stroke_col}" stroke-width="3" stroke-linejoin="round"></path>')
    return (f'<svg width="{size}" height="{size}" viewBox="0 0 100 100" aria-hidden="true">'
            + (f'<defs>{"".join(defs)}</defs>' if defs else '') + ''.join(body) + '</svg>')

THEMES = [
    ('Nova', 'Flower orange into the theme orange.', '#F7941D', '#F59113', '#FF8A3D', '#A9470C', '#A85200'),
    ('Geisha Girl', 'Red-orange base, theme red tips.', '#E4471B', '#BE2A2E', '#F0542F', '#7E2410', '#BE2A2E'),
    ('Pink Surprise', 'Gold base, theme pink for most of the petal.', '#F2B54A', '#D9685C', '#E5948C', '#C8642E', '#A8463D'),
    ('Sunset Buff', 'Apricot base into the theme colour.', '#F6C08E', '#C0503A', '#EFA064', '#93412A', '#B04732'),
    ('Citrus Cocktail', 'Orange heart into the theme yellow.', '#F59E1B', '#E6B400', '#F7D231', '#B8650C', '#7F6300'),
    ('Greenheart Orange', 'Orange base into the theme green (unlike the real flower).', '#F28A1C', '#4E7F1E', '#B8D65A', '#A9C83C', '#447019'),
    ('Snow Princess & Slate', 'Pale yellow base; slate tips in light, ivory in dark.', '#EFDD8E', '#4A5363', '#E8E4D8', '#3D3326', '#4A5363'),
]

rows = []
for name, note, base, tl, td, centre_c, ink in THEMES:
    u = ''.join(ch for ch in name.lower() if ch.isalnum())[:8]
    cl = {'grad': (base, tl), 'c': centre_c}
    cd = {'grad': (base, td), 'c': centre_c}
    big = ''.join(f'<div style="display:flex;justify-content:center">{svg(c, cl, 112, u+c+"L", "#ffffff")}</div>' for c in ('M1', 'M1s', 'M4'))
    dark = ''.join(svg(c, cd, 44, u+c+"D", '#161618') for c in ('M1', 'M1s', 'M4'))
    small = ''.join(svg(c, cl, 20, u+c+"S", '#ffffff') for c in ('M1', 'M1s', 'M4'))
    lines = svg('M1', cl, 64, u+'o1', '#ffffff', 'line', ink) + svg('M4', cl, 64, u+'o4', '#ffffff', 'line', ink)
    rows.append(f'''<div style="display:grid;grid-template-columns:220px repeat(3,minmax(0,1fr)) 200px 170px 110px;gap:16px;align-items:center;padding:10px 16px;background:#fff;border:1px solid #e6e6e9;border-radius:12px">
<div style="display:flex;flex-direction:column;gap:2px"><span style="font-weight:700;font-size:15px">{name}</span><span style="color:#6b6b73;font-size:12.5px">{note}</span></div>
{big}
<div style="display:flex;gap:10px;align-items:center;justify-content:center;background:#161618;border-radius:10px;padding:10px">{dark}</div>
<div style="display:flex;gap:6px;align-items:center;justify-content:center">{lines}</div>
<div style="display:flex;gap:10px;align-items:center;justify-content:center">{small}</div>
</div>''')

def river_poly():
    """filled river from the confluence (7.9,12) downward, widening smoothly."""
    segs = [((7.9, 12), (9.6, 12.9), (14.2, 14.6), (12.3, 17.4)),
            ((12.3, 17.4), (10.8, 19.6), (9.6, 20.8), (10.2, 22.2))]
    cen = []
    for a, b, c, d in segs:
        for k in range(16):
            t = k / 16
            cen.append(tuple((1-t)**3*a[i] + 3*(1-t)**2*t*b[i] + 3*(1-t)*t*t*c[i] + t**3*d[i] for i in range(2)))
    cen.append(segs[-1][3])
    n = len(cen)
    left, right = [], []
    for k, (x, y) in enumerate(cen):
        x0, y0 = cen[max(k-1, 0)]; x1, y1 = cen[min(k+1, n-1)]
        dx, dy = x1-x0, y1-y0; L = math.hypot(dx, dy) or 1
        nx, ny = -dy/L, dx/L
        t = k / (n-1)
        w = 0.75 + 0.6 * min(1, t / 0.35) ** 0.8   # half-width: two streams' worth, easing to the full river
        left.append((x + nx*w, y + ny*w)); right.append((x - nx*w, y - ny*w))
    pts = left + right[::-1]
    return 'M' + 'L'.join('%.2f %.2f' % p for p in pts) + 'Z'

R3_RIVER = river_poly()
R3_STREAMS = 'M3 3c3 .4 4.6 2 4.2 4.3S5.6 10.6 7.9 12M20 5c-1 3-3 4.5-5.5 5.5S9.6 11.6 7.9 12'
r3 = (f'<path d="{R3_STREAMS}" stroke-width="1.4"></path>'
      f'<path d="{R3_RIVER}" fill="currentColor" stroke="none"></path>'
      '<circle cx="10.2" cy="22.2" r="1.33" fill="currentColor" stroke="none"></circle>')
ic = lambda inner, sz: f'<svg width="{sz}" height="{sz}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{inner}</svg>'

html = f'''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Calendula mark in every theme</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
body{{margin:0}}
</style>
</helmet>
<div style="width:1740px;height:1260px;box-sizing:border-box;padding:36px 40px;display:flex;flex-direction:column;gap:12px;background:#f6f6f7;color:#18181b;font-family:Figtree,system-ui,sans-serif;font-size:13.5px;line-height:1.4">
<div style="display:flex;align-items:center;gap:16px;padding-bottom:6px">
<h1 style="margin:0;font-size:24px;font-weight:700">Calendula mark, round 3</h1>
<span style="color:#6b6b73;flex:1">Each flower starts in its real base colour and turns into the theme colour for most of the petal (light theme colour on light, dark theme colour on dark). All petals now cup gently inward, M1 too: it's seen very slightly from below the top so the cup shows.</span>
<div style="display:flex;align-items:center;gap:12px;padding:10px 14px;background:#fff;border:1px solid #e6e6e9;border-radius:12px">{ic(r3, 40)}<div style="display:flex;flex-direction:column"><span style="font-weight:700">R3, round 3</span><span style="color:#6b6b73;font-size:12.5px">Joins halfway; the river widens from the join</span></div><span style="display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;background:#BE2A2E1f;color:#BE2A2E;font-weight:600">{ic(r3, 18)}Sources</span></div>
</div>
<div style="display:grid;grid-template-columns:220px repeat(3,minmax(0,1fr)) 200px 170px 110px;gap:16px;padding:0 16px;color:#6b6b73;font-size:12.5px;font-weight:600"><span>Theme</span><span style="text-align:center">M1</span><span style="text-align:center">M1s</span><span style="text-align:center">M4</span><span style="text-align:center">On dark</span><span style="text-align:center">Line: M1, M4</span><span style="text-align:center">20 px</span></div>
{''.join(rows)}
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":1740,"height":1260}}}}'>
class Component extends DCLogic {{
  renderVals() {{ return {{}}; }}
}}
</script>
</body>
</html>
'''
open(os.path.join(D, 'ST-mark2.dc.html'), 'w', encoding='utf-8').write(html)
print(len(html))
