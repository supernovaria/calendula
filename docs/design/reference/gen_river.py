"""River icon variants for the Sources menu item (24x24, Lucide-like). Writes project/ST-river.dc.html
and preview-river.html (plain page for a local screenshot)."""
import math, os
D = os.path.dirname(os.path.abspath(__file__))

def cub(a, b, c, d, n=16):
    return [tuple((1-t)**3*a[i] + 3*(1-t)**2*t*b[i] + 3*(1-t)*t*t*c[i] + t**3*d[i] for i in range(2))
            for t in (k / n for k in range(n))]

def centreline(segs, n=16):
    pts = []
    for s in segs:
        pts += cub(*s, n=n)
    pts.append(segs[-1][3])
    return pts

def ribbon(pts, width):
    """filled band along pts; width(t) = half-width at t in [0,1]."""
    n = len(pts); left, right = [], []
    for k, (x, y) in enumerate(pts):
        x0, y0 = pts[max(k-1, 0)]; x1, y1 = pts[min(k+1, n-1)]
        dx, dy = x1-x0, y1-y0; L = math.hypot(dx, dy) or 1
        nx, ny = -dy/L, dx/L
        w = width(k / (n-1))
        left.append((x + nx*w, y + ny*w)); right.append((x - nx*w, y - ny*w))
    return 'M' + 'L'.join('%.2f %.2f' % p for p in left + right[::-1]) + 'Z'

def banks(pts, width):
    """the two bank lines of a band (outline style)."""
    n = len(pts); left, right = [], []
    for k, (x, y) in enumerate(pts):
        x0, y0 = pts[max(k-1, 0)]; x1, y1 = pts[min(k+1, n-1)]
        dx, dy = x1-x0, y1-y0; L = math.hypot(dx, dy) or 1
        nx, ny = -dy/L, dx/L
        w = width(k / (n-1))
        left.append((x + nx*w, y + ny*w)); right.append((x - nx*w, y - ny*w))
    pl = lambda ps: 'M' + 'L'.join('%.2f %.2f' % p for p in ps)
    return pl(left), pl(right)

def ease(t, reach=0.35, a=0.75, b=0.6):
    return a + b * min(1, t / reach) ** 0.8

P = lambda d, sw=1.4: f'<path d="{d}" stroke-width="{sw}"></path>'
F = lambda d: f'<path d="{d}" fill="currentColor" stroke="none"></path>'
DOT = lambda x, y, r: f'<circle cx="{x}" cy="{y}" r="{r}" fill="currentColor" stroke="none"></circle>'

V = []  # (code, name, note, svg inner)

# R3 (current, for reference)
r3_c = centreline([((7.9, 12), (9.6, 12.9), (14.2, 14.6), (12.3, 17.4)), ((12.3, 17.4), (10.8, 19.6), (9.6, 20.8), (10.2, 22.2))])
V.append(('R3', 'Now: two streams', 'In the app today. Joins halfway, widens from the join.',
          P('M3 3c3 .4 4.6 2 4.2 4.3S5.6 10.6 7.9 12M20 5c-1 3-3 4.5-5.5 5.5S9.6 11.6 7.9 12')
          + F(ribbon(r3_c, ease)) + DOT(10.2, 22.2, 1.33)))

# R4 three springs
c4 = centreline([((12, 11.5), (12.6, 13.6), (14.6, 15.2), (13.6, 17.6)), ((13.6, 17.6), (12.8, 19.6), (11.2, 20.6), (11.6, 22.2))])
V.append(('R4', 'Three streams', 'More sources, one river: the app gathers several calendars.',
          P('M3.5 3.5c2.6.6 3.6 2.4 4.4 4.2S10.2 10.8 12 11.5', 1.25)
          + P('M12.4 2.5c-1 2.2.4 4-.2 5.6S11.6 10.4 12 11.5', 1.25)
          + P('M20.5 4.5c-1.4 2.4-3.4 3.2-5 4.2S12.6 10.6 12 11.5', 1.25)
          + F(ribbon(c4, lambda t: ease(t, 0.3, 0.85, 0.7))) + DOT(11.6, 22.2, 1.55)))

# R5 spring: a small pool where the water rises (with a ripple), the river runs out of it and widens
c5 = centreline([((8.4, 8.5), (9, 11), (13.6, 11.4), (13.8, 14.6)), ((13.8, 14.6), (14, 17.6), (11, 19.4), (11.8, 22))])
V.append(('R5', 'Spring', 'A spring (a small pool where the water rises) and the river it becomes.',
          '<ellipse cx="7.2" cy="5.2" rx="2.4" ry="1.6" fill="currentColor" stroke="none"></ellipse>'
          + '<ellipse cx="7.2" cy="5.2" rx="5" ry="3.4" stroke-width="1.3"></ellipse>'
          + F(ribbon(c5, lambda t: 0.8 + 0.85 * t ** 0.9)) + DOT(11.8, 22, 1.65)))

# R6 tributary: a main river from the top, a thin side stream joins from the right
c6 = centreline([((6.5, 2.5), (6.2, 6.4), (10.6, 8.2), (11.2, 11.8)), ((11.2, 11.8), (11.8, 15.4), (8.6, 17.6), (9.8, 21.8))])
V.append(('R6', 'Tributary', 'One river, a smaller stream joining from the side, like on a map.',
          F(ribbon(c6, lambda t: 0.6 + 0.35 * min(1, t / 0.45) + 0.65 * max(0, (t - 0.45) / 0.55) ** 0.7))
          + P('M20.5 6c-1.6 2.6-3.4 3.4-5.4 4.4S11.8 12.6 11.3 13.4', 1.2) + DOT(9.8, 21.8, 1.62)))

# R7 banks: the two streams become the two banks of one river that opens up (outline, like the other icons)
c7 = centreline([((12, 11), (12.4, 14), (14.4, 15.6), (13.6, 18.6)), ((13.6, 18.6), (13, 20.6), (11.8, 21.4), (12, 22.6))])
bl, br = banks(c7, lambda t: 0.9 + 2.3 * min(1, t / 0.75) ** 0.85)
l0 = bl[1:].split('L')[0].replace(' ', ','); r0 = br[1:].split('L')[0].replace(' ', ',')
V.append(('R7', 'Banks', 'Each stream becomes one bank of the river: lines, like the other menu icons.',
          P(f'M3.4 3c3 .6 4.4 2.4 5 4.4S9.6 10.4 {l0.replace(",", " ")}', 1.6)
          + P(f'M20.6 3c-3 .6-4.4 2.4-5 4.4S14.4 10.4 {r0.replace(",", " ")}', 1.6)
          + P(bl, 1.6) + P(br, 1.6)))

# R8 streams into a pool: two streams flow into a round pool (everything gathers in one place)
V.append(('R8', 'Into a pool', 'Two streams fill one pool: everything gathers in your calendar.',
          P('M3.2 3c2.8.6 3.8 2.6 4.2 4.6s1.4 4 3.2 5', 1.35) + P('M20.6 3.4c-1.2 2.6-2.8 3.8-4.4 5s-2 3.2-2.8 4.4', 1.35)
          + '<ellipse cx="12" cy="17.6" rx="8" ry="4.6" fill="currentColor" stroke="none"></ellipse>'
          + '<path d="M7.4 17.2c1.2-.8 2.2-.8 3.2 0s2 .8 3.2 0" stroke="var(--bg, #fff)" stroke-width="1.1"></path>'))

# R9 meander: one stream from a small spring dot, swinging left and right, wider at every bend
c9 = centreline([((12, 2.6), (17.4, 3.4), (17.2, 7.4), (12, 8.6)), ((12, 8.6), (6.2, 9.8), (5.8, 14.2), (11.6, 15.2)),
                 ((11.6, 15.2), (17.6, 16.2), (17.2, 20.6), (12, 21.6))], n=20)
V.append(('R9', 'Meander', 'A single stream that widens as it winds down the valley.',
          DOT(12, 2.6, 0.8) + F(ribbon(c9, lambda t: 0.55 + 1.15 * t ** 1.2))))

# R10 waves: streams join over two wave lines (water), lighter and more abstract
V.append(('R10', 'Streams and waves', 'Two streams join and run into water (wave lines).',
          P('M4 2.8c2.6.6 3.8 2.4 4.4 4.4S10.2 10.4 12 11', 1.4) + P('M20 2.8c-2.6.6-3.8 2.4-4.4 4.4S13.8 10.4 12 11', 1.4)
          + P('M12 11v3', 2) + P('M3 16.6c1.5 0 1.5-1.2 3-1.2s1.5 1.2 3 1.2 1.5-1.2 3-1.2 1.5 1.2 3 1.2 1.5-1.2 3-1.2 1.5 1.2 3 1.2', 1.8)
          + P('M3 20.8c1.5 0 1.5-1.2 3-1.2s1.5 1.2 3 1.2 1.5-1.2 3-1.2 1.5 1.2 3 1.2 1.5-1.2 3-1.2 1.5 1.2 3 1.2', 1.8)))

ic = lambda inner, sz: (f'<svg width="{sz}" height="{sz}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
                        f'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{inner}</svg>')

# the other three menu icons, to see the river next to its neighbours
COMPASS = '<circle cx="12" cy="12" r="10" stroke-width="2"></circle><path d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z" stroke-width="2"></path>'
TRAM = '<rect width="16" height="16" x="4" y="3" rx="2" stroke-width="2"></rect><path d="M4 11h16M12 3v8m-4 8-2 3m12 0-2-3M8 15h.01M16 15h.01" stroke-width="2"></path>'
COG = '<path d="M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z" stroke-width="2"></path><path d="M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z" stroke-width="2"></path><path d="M12 2v2M12 22v-2M17 20.66l-1-1.73M11 10.27 7 3.34M20.66 17l-1.73-1M3.34 7l1.73 1M14 12h8M2 12h2M20.66 7l-1.73 1M3.34 17l1.73-1M17 3.34l-1 1.73M11 13.73l-4 6.93" stroke-width="2"></path>'

def card(code, name, note, inner):
    menu = ''.join(
        f'<div style="display:flex;align-items:center;gap:10px;padding:6px 10px;border-radius:8px;{sel}">{ic(i, 18)}<span>{lbl}</span></div>'
        for i, lbl, sel in ((COMPASS, 'Overview', 'color:#3f3f46'),
                            (inner, 'Sources', 'background:#BE2A2E1f;color:#BE2A2E;font-weight:600'),
                            (TRAM, 'Travel', 'color:#3f3f46'), (COG, 'Settings', 'color:#3f3f46')))
    tabs = ''.join(f'<div style="display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11px;{c}">{ic(i, 22)}<span>{l}</span></div>'
                   for i, l, c in ((COMPASS, 'Overview', 'color:#a1a1aa'), (inner, 'Sources', 'color:#F0542F;font-weight:600'),
                                   (TRAM, 'Travel', 'color:#a1a1aa'), (COG, 'Settings', 'color:#a1a1aa')))
    return f'''<div style="display:flex;flex-direction:column;gap:12px;padding:16px;background:#fff;border:1px solid #e6e6e9;border-radius:14px">
<div style="display:flex;align-items:baseline;gap:8px"><span style="font-weight:700;font-size:16px">{code}</span><span style="font-weight:600">{name}</span></div>
<span style="color:#6b6b73;font-size:12.5px;min-height:34px">{note}</span>
<div style="display:flex;align-items:center;justify-content:center;gap:22px;padding:6px 0;color:#18181b">{ic(inner, 72)}<span style="--bg:#18181b;display:flex;align-items:center;justify-content:center;width:72px;height:72px;border-radius:12px;background:#18181b;color:#ECECEE">{ic(inner.replace('var(--bg, #fff)', '#18181b'), 40)}</span></div>
<div style="display:flex;flex-direction:column;gap:2px;font-size:13.5px">{menu}</div>
<div style="display:flex;justify-content:space-around;padding:8px 4px 4px;background:#161618;border-radius:10px">{tabs.replace('var(--bg, #fff)', '#161618')}</div>
</div>'''

cards = ''.join(card(*v) for v in V)
body = f'''<div style="width:1740px;box-sizing:border-box;padding:36px 40px;display:flex;flex-direction:column;gap:18px;background:#f6f6f7;color:#18181b;font-family:Figtree,system-ui,sans-serif;font-size:13.5px;line-height:1.4">
<div style="display:flex;align-items:baseline;gap:16px"><h1 style="margin:0;font-size:24px;font-weight:700">Sources icon: more rivers</h1>
<span style="color:#6b6b73">Each shown big, on dark, in the desktop menu (18 px) and the phone tab bar (22 px). R3 is the one in the app now.</span></div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px">{cards}</div>
</div>'''

html = f'''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Sources icon: more rivers</title>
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
{body}
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":1740,"height":1000}}}}'>
class Component extends DCLogic {{
  renderVals() {{ return {{}}; }}
}}
</script>
</body>
</html>
'''
open(os.path.join(D, 'project', 'ST-river.dc.html'), 'w', encoding='utf-8').write(html)
open(os.path.join(D, 'preview-river.html'), 'w', encoding='utf-8').write(f'<!doctype html><meta charset="utf-8"><body style="margin:0">{body}</body>')
print('ok', len(V))
