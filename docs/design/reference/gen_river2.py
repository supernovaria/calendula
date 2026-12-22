"""Round 2 of the Sources icon: two streams joining (like R3) and meanders with a join.
Writes project/ST-river2.dc.html and preview-river2.html."""
import os
D = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(D, 'gen_river.py'), encoding='utf-8').read()
ns = {'__file__': os.path.join(D, 'gen_river.py')}
exec(src.split('V = []')[0], ns)                       # helpers only
exec('def card' + src.split('def card')[1].split('cards = ')[0], ns)  # card()
exec(src.split("ic = lambda")[0].split('V = []')[0], ns)
ns['ic'] = eval('lambda' + src.split('ic = lambda')[1].split('\n\n')[0], ns)
for k in ('COMPASS', 'TRAM', 'COG'):
    ns[k] = eval(src.split(f'{k} = ')[1].split('\n')[0], ns)
centreline, ribbon, ease, P, F, DOT, card = (ns[k] for k in ('centreline', 'ribbon', 'ease', 'P', 'F', 'DOT', 'card'))

def river(segs, w, n=16):
    return F(ribbon(centreline(segs, n), w))

def grow(a, b, reach=0.35, p=0.8):
    return lambda t: a + b * min(1, t / reach) ** p

V = []

# J1: R3 as it is now (reference)
V.append(('R3', 'Now', 'In the app today.',
          P('M3 3c3 .4 4.6 2 4.2 4.3S5.6 10.6 7.9 12M20 5c-1 3-3 4.5-5.5 5.5S9.6 11.6 7.9 12')
          + river([((7.9, 12), (9.6, 12.9), (14.2, 14.6), (12.3, 17.4)), ((12.3, 17.4), (10.8, 19.6), (9.6, 20.8), (10.2, 22.2))], ease)
          + DOT(10.2, 22.2, 1.33)))

# J2: later join, two thirds down; a short, wide river
V.append(('J2', 'Late join', 'Two long streams, joined two thirds down; short wide river.',
          P('M3.5 2.5c2.6.8 3.4 2.8 3.2 5s.4 5.2 3.4 7.6', 1.35) + P('M19.5 2.5c-.6 2.6-2.4 3.6-3.6 5.2s-1.2 5-5.8 7.3', 1.35)
          + river([((10.1, 15.1), (12, 16.4), (13.4, 18.2), (12.2, 20.2)), ((12.2, 20.2), (11.6, 21.1), (11.2, 21.7), (11.4, 22.4))], grow(0.75, 0.85, 0.4))
          + DOT(11.4, 22.4, 1.55)))

# J3: early join, a long river with one big bend
V.append(('J3', 'Early join', 'Joined a third of the way down; long river with one big bend.',
          P('M3.5 2.8c1.8.6 3 1.6 3.6 3.2S8.6 7.6 9.8 8', 1.3) + P('M14.8 2.4c-.2 1.8-1 3.2-2.2 4S10.6 7.6 9.8 8', 1.3)
          + river([((9.8, 8), (8.6, 8.6), (5.4, 11), (7.8, 13.6)), ((7.8, 13.6), (10.4, 16.2), (16.6, 15.4), (15.6, 19.4)),
                   ((15.6, 19.4), (15.2, 21), (13.6, 21.8), (13.8, 22.4))], grow(0.72, 0.95, 0.45)) + DOT(13.8, 22.4, 1.62)))

# J4: both streams wiggle before they meet
V.append(('J4', 'Winding streams', 'Both streams wind on their way down before joining.',
          P('M3 2.6c2 .2 2.2 1.8 1.2 2.8s-.6 2.6 1.2 3 1.6 2.4 2.6 3.6', 1.3)
          + P('M20.4 3c-1.8-.2-2.6 1.2-1.6 2.4s.4 2.6-1.4 2.8-3 1.6-4.4 2.4-2.6.8-3.4 1.4', 1.3)
          + river([((8.2, 12), (9.8, 12.8), (14, 14.6), (12.4, 17.4)), ((12.4, 17.4), (11, 19.6), (9.8, 20.8), (10.4, 22.2))], ease)
          + DOT(10.4, 22.2, 1.33)))

# J5: meander; a second stream comes in from the right at the first bend
V.append(('J5', 'Meander + side stream', 'The meander, with a second stream joining at its first bend.',
          DOT(5.2, 2.4, 0.7)
          + river([((5.2, 2.4), (11.6, 2.6), (13.4, 6.4), (9, 8.4)), ((9, 8.4), (4.8, 10.2), (4.6, 13.8), (10.2, 14.8)),
                   ((10.2, 14.8), (16.4, 15.8), (16.4, 20.6), (11, 21.8))], lambda t: 0.6 + 0.3 * min(1, t / 0.2) + 0.85 * max(0, (t - 0.2) / 0.8) ** 0.9, n=20)
          + P('M21.2 3.2c-.4 2-1.6 3.4-3.6 4.2S13.6 8 11.8 7.6', 1.25)))

# J6: two heads, then a meander
V.append(('J6', 'Two heads, then meander', 'Two streams meet near the top, then the river winds down.',
          P('M3 2.2c2 .6 3.4 1.8 4.6 3.2S10.2 7.6 12 8', 1.3) + P('M21 2.2c-2 .6-3.4 1.8-4.6 3.2S13.8 7.6 12 8', 1.3)
          + river([((12, 8), (16.6, 8.8), (16.6, 12.2), (11.8, 13.2)), ((11.8, 13.2), (6.6, 14.2), (6.6, 18), (11.4, 19)),
                   ((11.4, 19), (14.4, 19.6), (15, 21.2), (13.4, 22.3))], lambda t: 0.75 + 1.0 * t ** 1.1, n=20)
          + DOT(13.4, 22.3, 1.72)))

# J7: meander with the second stream joining lower down, on the inside of the second bend
V.append(('J7', 'Meander, late side stream', 'The meander, with a stream from the left joining halfway.',
          DOT(15.4, 2.4, 0.7)
          + river([((15.4, 2.4), (10.2, 3), (9.6, 6.8), (13.4, 8.2)), ((13.4, 8.2), (18.4, 9.8), (18.2, 14), (13, 14.8)),
                   ((13, 14.8), (7.6, 15.6), (7.8, 20.4), (12.8, 21.8))], lambda t: 0.55 + 0.3 * min(1, t / 0.55) + 0.9 * max(0, (t - 0.55) / 0.45) ** 0.85, n=20)
          + P('M2.8 8.6c1.4 1.4 2.4 3 4.6 4.2s4.4 1.6 6 1.9', 1.25)))

# J8: unequal pair, like R3 but the right stream is the main one and the left a thin side stream
V.append(('J8', 'Main + small stream', 'Like now, but one stream is the main one and the other a small side stream.',
          P('M3.4 4.6c1.8 1 2.6 2.4 2.8 3.8s.8 2.6 2 3.4', 1.1)
          + river([((17.6, 2.4), (17.4, 5), (14, 7), (10.8, 9.2)), ((10.8, 9.2), (8.4, 10.8), (7, 11.6), (8.2, 12))], lambda t: 0.7 + 0.12 * t)
          + river([((8.2, 12), (9.8, 12.8), (14.2, 14.6), (12.4, 17.4)), ((12.4, 17.4), (11, 19.6), (9.8, 20.8), (10.4, 22.2))], grow(0.85, 0.55))
          + DOT(10.4, 22.2, 1.38)))

cards = ''.join(card(*v) for v in V)
body = f'''<div style="width:1740px;box-sizing:border-box;padding:36px 40px;display:flex;flex-direction:column;gap:18px;background:#f6f6f7;color:#18181b;font-family:Figtree,system-ui,sans-serif;font-size:13.5px;line-height:1.4">
<div style="display:flex;align-items:baseline;gap:16px"><h1 style="margin:0;font-size:24px;font-weight:700">Sources icon, round 2: streams joining</h1>
<span style="color:#6b6b73">More takes on two streams joining (like now), and the meander with a second stream joining it.</span></div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px">{cards}</div>
</div>'''
html = f'''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Sources icon, round 2</title>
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
open(os.path.join(D, 'project', 'ST-river2.dc.html'), 'w', encoding='utf-8').write(html)
open(os.path.join(D, 'preview-river2.html'), 'w', encoding='utf-8').write(f'<!doctype html><meta charset="utf-8"><body style="margin:0">{body}</body>')
print('ok', len(V))
