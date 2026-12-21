"""Build config/transit.json: the Bangkok rail map behind the "Bangkok rail" view.

The output is committed, so the game builds without any of the sources below.
Re-run this only to refresh the map.

Sources (fetch them first, then pass the folders as arguments):
  1. Thai Open Transit (github.com/Nukaze/thai-open-transit), data ODbL 1.0.
     Every open line, station and segment, with OpenStreetMap track geometry.
     Its apps/web/public/basemap/bangkok.pmtiles is a Protomaps extract of
     OpenStreetMap (ODbL). The river, the coast, the province borders and the
     motorways come from it, as do the State Railway tracks and halts that the
     Red Line extensions will use.
  2. The BMA GIS rail layer (Bangkok Metropolitan Administration), stations and
     routes. Only the Orange Line east is taken from it: it is the one source
     with that line's stations and alignment while it is still being built.
     A snapshot is kept in github.com/jamesperenchio1/bangkok_transit
     (data/raw/bma-stations.geojson, bma-lines.geojson).

The result is a derived database of OpenStreetMap and Thai Open Transit data,
so config/transit.json is under the ODbL 1.0 too. The map credits all three.

usage: python3 scripts/build_transit.py THAI_OPEN_TRANSIT_DIR BMA_DIR
needs: pip install pmtiles mapbox-vector-tile shapely networkx
"""
import glob, gzip, json, math, os, sys
import mapbox_vector_tile, networkx as nx
from pmtiles.reader import Reader, MmapSource
from shapely.geometry import shape, mapping, box, LineString, Point
from shapely.ops import unary_union

TOT, BMA = sys.argv[1], sys.argv[2]
OUT = os.path.join(os.path.dirname(__file__), '..', 'config', 'transit.json')

# ---- the frame: an equirectangular projection, 1000 units wide -------------
W_LON, E_LON, S_LAT, N_LAT = 100.26, 100.86, 13.52, 14.10
LAT0 = math.radians((S_LAT + N_LAT) / 2)
K = 1000 / ((E_LON - W_LON) * math.cos(LAT0))
H = round((N_LAT - S_LAT) * K)
def xy(lon, lat): return (round((lon - W_LON) * math.cos(LAT0) * K, 1), round((N_LAT - lat) * K, 1))
def km(coords):
    return sum(math.dist(((a[0] - b[0]) * math.cos(LAT0), a[1] - b[1]), (0, 0)) * 111.32 for a, b in zip(coords, coords[1:]))
def path(coords):
    pts = [xy(*c) for c in coords]
    out, last = [], None
    for p in pts:
        if p != last: out.append(p); last = p
    return 'M' + 'L'.join(f'{x:g} {y:g}' for x, y in out)
def poly_path(geom):
    d = []
    polys = [geom] if geom.geom_type == 'Polygon' else list(getattr(geom, 'geoms', []))
    for p in polys:
        if p.geom_type != 'Polygon' or p.is_empty: continue
        for ring in [p.exterior, *p.interiors]:
            d.append(path(ring.coords) + 'Z')
    return ''.join(d)
def line_path(geom):
    lines = [geom] if geom.geom_type == 'LineString' else [g for g in getattr(geom, 'geoms', []) if g.geom_type == 'LineString']
    return ''.join(path(l.coords) for l in lines if len(l.coords) > 1)

# Game quarter index: 0 = 2026 Q2, the first quarter of the term.
def qidx(date):
    y, m = int(date[:4]), int(date[5:7])
    return (y - 2026) * 4 + (m - 1) // 3 - 1

# ---- basemap, from the Protomaps extract ----------------------------------
R = Reader(MmapSource(open(os.path.join(TOT, 'apps/web/public/basemap/bangkok.pmtiles'), 'rb')))
def tile_of(lon, lat, z):
    n = 2 ** z
    return ((lon + 180) / 360 * n,
            (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n)
def layer(name, z, bbox=(W_LON, S_LAT, E_LON, N_LAT), pred=lambda p: True):
    x0, y1 = tile_of(bbox[0], bbox[1], z); x1, y0 = tile_of(bbox[2], bbox[3], z)
    out = []
    for tx in range(int(x0), int(x1) + 1):
        for ty in range(int(y0), int(y1) + 1):
            raw = R.get(z, tx, ty)
            if not raw: continue
            raw = gzip.decompress(raw) if raw[:2] == b'\x1f\x8b' else raw
            t = mapbox_vector_tile.decode(raw, default_options={'y_coord_down': True})
            if name not in t: continue
            ext = t[name].get('extent', 4096); n = 2 ** z
            def ll(px, py):
                X, Y = tx + px / ext, ty + py / ext
                return (X / n * 360 - 180, math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * Y / n)))))
            def conv(c, depth):
                return ll(*c) if depth == 0 else [conv(v, depth - 1) for v in c]
            depth = {'Point': 0, 'LineString': 1, 'MultiPoint': 1, 'Polygon': 2, 'MultiLineString': 2, 'MultiPolygon': 3}
            for f in t[name]['features']:
                if not pred(f['properties']): continue
                gm = f['geometry']
                out.append((f['properties'], shape({'type': gm['type'], 'coordinates': conv(gm['coordinates'], depth[gm['type']])})))
    return out

frame = box(W_LON, S_LAT, E_LON, N_LAT)
tol = 0.0006  # about 60 m
land = unary_union([g.buffer(0) for p, g in layer('earth', 10)]).intersection(frame).simplify(tol)
water_polys = [g.buffer(0) for p, g in layer('water', 12, pred=lambda p: p.get('kind') in ('river', 'water', 'lake', 'basin', 'dock'))
               if g.geom_type in ('Polygon', 'MultiPolygon')]
water = unary_union(water_polys).intersection(frame)
# Drop ponds and fish farms: keep water bodies over about 0.3 km².
water = unary_union([p for p in getattr(water, 'geoms', [water]) if p.area > 2.5e-5]).simplify(tol)
bounds = unary_union([g for p, g in layer('boundaries', 10, pred=lambda p: p.get('kind') == 'region')]).intersection(frame).simplify(tol)
motorways = unary_union([g for p, g in layer('roads', 11, pred=lambda p: p.get('kind') == 'highway' and p.get('kind_detail') == 'motorway')]).intersection(frame).simplify(tol)
basemap = {'land': poly_path(land), 'water': poly_path(water), 'borders': line_path(bounds), 'motorways': line_path(motorways)}

# ---- the open network, from Thai Open Transit -----------------------------
L = {d['id']: d for d in (json.load(open(f)) for f in glob.glob(os.path.join(TOT, 'data/source/lines/*.json')))}
S = {d['id']: d for d in (json.load(open(f)) for f in glob.glob(os.path.join(TOT, 'data/source/stations/*.json')))}
G = [json.load(open(f)) for f in sorted(glob.glob(os.path.join(TOT, 'data/source/segments/*.json')))]

# Owners and operators as of December 2026. The BMA's Green and Gold lines pass
# to the MRTA under the memorandum the cabinet takes up on 22 December 2026;
# BTSC keeps running the trains.
LINES = {
    'BTS_SUKHUMVIT': dict(name='Sukhumvit Line', short='Green', system='BTS', owner='BMA', operator='BTSC', toMRTA=True),
    'BTS_SILOM':     dict(name='Silom Line', short='Dark Green', system='BTS', owner='BMA', operator='BTSC', toMRTA=True),
    'BTS_GOLD':      dict(name='Gold Line', short='Gold', system='BTS', owner='BMA', operator='BTSC', toMRTA=True),
    'MRT_BLUE':      dict(name='Blue Line', short='Blue', system='MRT', owner='MRTA', operator='BEM'),
    'MRT_PURPLE':    dict(name='Purple Line', short='Purple', system='MRT', owner='MRTA', operator='BEM'),
    'MRT_PINK':      dict(name='Pink Line', short='Pink', system='MRT', owner='MRTA', operator='Northern Bangkok Monorail'),
    'MRT_YELLOW':    dict(name='Yellow Line', short='Yellow', system='MRT', owner='MRTA', operator='Eastern Bangkok Monorail'),
    'MRT_ORANGE':    dict(name='Orange Line', short='Orange', system='MRT', owner='MRTA', operator='BEM'),
    'MRT_BROWN':     dict(name='Brown Line', short='Brown', system='MRT', owner='MRTA', operator='to be tendered'),
    'MRT_SILVER':    dict(name='Silver Line', short='Silver', system='MRT', owner='MRTA', operator='to be tendered'),
    'MRT_GREY':      dict(name='Grey Line', short='Grey', system='MRT', owner='MRTA', operator='to be tendered'),
    'ARL_AIRPORT':   dict(name='Airport Rail Link', short='Airport', system='ARL', owner='SRT', operator='Asia Era One'),
    'SRT_DARKRED':   dict(name='Dark Red Line', short='Dark Red', system='SRT', owner='SRT', operator='SRT Electrified Train'),
    'SRT_LIGHTRED':  dict(name='Light Red Line', short='Light Red', system='SRT', owner='SRT', operator='SRT Electrified Train'),
}
COLORS = {k: L[k]['color_hex'] for k in L}
COLORS['MRT_ORANGE'] = '#F2711C'
# Thai Open Transit's Blue is a navy that disappears on a dark map; the MRTA's
# own Blue Line color reads on it.
COLORS['MRT_BLUE'] = '#2E6BE6'
COLORS['MRT_PURPLE'] = '#9B6BF2'
COLORS['ARL_AIRPORT'] = '#B23A48'
COLORS.update(MRT_BROWN='#A0703C', MRT_SILVER='#B8C0C8', MRT_GREY='#8A8F96')

stations, segments = {}, []
for s in S.values():
    lon, lat = s['coords']['geo']['lon'], s['coords']['geo']['lat']
    stations[s['id']] = dict(id=s['id'], en=s['name_en'], th=s['name_th'], x=xy(lon, lat)[0], y=xy(lon, lat)[1],
                             lines=sorted({v['line'] for v in s['validity']}), open=max(qidx(min(v['from'] for v in s['validity'])), -1))
for g in G:
    a, b = S[g['from_station']], S[g['to_station']]
    coords = g['geometry']['coordinates'] if g['geometry'] else [
        (a['coords']['geo']['lon'], a['coords']['geo']['lat']), (b['coords']['geo']['lon'], b['coords']['geo']['lat'])]
    segments.append(dict(line=g['line'], d=path(coords), km=round(km(coords), 2), open=max(qidx(g['validity'][0]['from']), -1)))

# ---- Orange Line east, from the BMA GIS layer ------------------------------
# The BMA layer still uses the old names; the codes are the MRTA's (OR13-OR29).
ORANGE = [('ศูนย์วัฒนธรรมแห่งประเทศไทย', 'OR13', 'Thailand Cultural Centre', 'ศูนย์วัฒนธรรมแห่งประเทศไทย'),
          ('รฟม.', 'OR14', 'MRTA', 'รฟม.'), ('ประดิษฐ์มนูธรรม', 'OR15', 'Wat Phra Ram 9', 'วัดพระราม 9'),
          ('รามคำแหง 12', 'OR16', 'Ramkhamhaeng 12', 'รามคำแหง 12'),
          ('รามคำแหง', 'OR17', 'Ramkhamhaeng University', 'มหาวิทยาลัยรามคำแหง'),
          ('สนามกีฬาหัวหมาก', 'OR18', 'SAT', 'กกท.'), ('หัวหมาก', 'OR19', 'Ramkhamhaeng 40', 'รามคำแหง 40'),
          ('ลำสาลี', 'OR20', 'Yaek Lam Sali', 'แยกลำสาลี'), ('ศรีบูรพา', 'OR21', 'Si Burapha', 'ศรีบูรพา'),
          ('คลองบ้านม้า', 'OR22', 'Khlong Ban Ma', 'คลองบ้านม้า'), ('สัมมากร', 'OR23', 'Sammakorn', 'สัมมากร'),
          ('น้อมเกล้า', 'OR24', 'Nom Klao', 'น้อมเกล้า'), ('ราษฎร์พัฒนา', 'OR25', 'Rat Phatthana', 'ราษฎร์พัฒนา'),
          ('มีนพัฒนา', 'OR26', 'Min Phatthana', 'มีนพัฒนา'), ('เคหะรามคำแหง', 'OR27', 'Kheha Ramkhamhaeng', 'เคหะรามคำแหง'),
          ('มีนบุรี', 'OR28', 'Min Buri', 'มีนบุรี'), ('แยกร่มเกล้า', 'OR29', 'Yaek Rom Klao', 'แยกร่มเกล้า')]
bma_st = json.load(open(os.path.join(BMA, 'bma-stations.geojson')))['features']
bma_ln = json.load(open(os.path.join(BMA, 'bma-lines.geojson')))['features']
orange = {f['properties']['NAME'].removeprefix('สถานี'): f['geometry']['coordinates']
          for f in bma_st if f['properties']['COLOR_E'] == 'Orange Line'}
# Opens with the game's news event (2027 Q4, free trial running from December
# 2027, fares from January 2028); built from the start of the term.
EVENTS = {e['id']: e for e in json.load(open(os.path.join(os.path.dirname(__file__), '..', 'config', 'events.json')))['events']}
OR_OPEN = dict(flag='orange_line_east_open', news=EVENTS['orange_line_east']['headline'], q=6, from_q=-1, due='December 2027')
for old, code, en, th in ORANGE:
    lon, lat = orange[old]
    stations[code] = dict(id=code, en=en, th=th, x=xy(lon, lat)[0], y=xy(lon, lat)[1], lines=['MRT_ORANGE'], **OR_OPEN)
og = next(f for f in bma_ln if f['properties']['COLOR_E'] == 'Orange Line')['geometry']
oc = og['coordinates'] if og['type'] == 'LineString' else [c for part in og['coordinates'] for c in part]
segments.append(dict(line='MRT_ORANGE', d=path(oc), km=round(km(oc), 2), **OR_OPEN))

# ---- Red Line extensions, along the State Railway's existing tracks --------
# Contracts signed May 2026, works from July 2026, completion due March 2029;
# the SRT expects both to open in 2029 (2029 Q4 here, to allow for testing).
RED_OPEN = dict(q=14, from_q=1, due='2029')
rails = layer('roads', 14, bbox=(100.26, 13.74, 100.62, 14.10), pred=lambda p: p.get('kind') == 'rail' and p.get('kind_detail') == 'rail')
halts = {(p.get('name:en') or p.get('name')): g for p, g in layer('pois', 15, bbox=(100.26, 13.74, 100.62, 14.10),
         pred=lambda p: p.get('kind') in ('station', 'halt'))}
net = nx.Graph()
for p, g in rails:
    for ln in ([g] if g.geom_type == 'LineString' else list(g.geoms)):
        c = [(round(x, 6), round(y, 6)) for x, y in ln.coords]
        for u, v in zip(c, c[1:]):
            net.add_edge(u, v, w=math.dist(u, v))
# Tiles cut the tracks at their edges, and parallel tracks share no node where
# they meet. Link every track point to the others within about 40 m, at three
# times the cost, so the route keeps to one track where it can.
nodes = list(net.nodes)
cell = {}
for n in nodes: cell.setdefault((round(n[0], 3), round(n[1], 3)), []).append(n)
for n in nodes:
    cx, cy = round(n[0], 3), round(n[1], 3)
    for dx in (-0.001, 0, 0.001):
        for dy in (-0.001, 0, 0.001):
            for m in cell.get((round(cx + dx, 3), round(cy + dy, 3)), []):
                if m != n and not net.has_edge(n, m) and math.dist(n, m) < 0.0004:
                    net.add_edge(n, m, w=3 * math.dist(n, m))
# A few short stretches are missing from the extract (one near Chiang Rak is
# about 500 m): link each piece of track to the nearest other piece within 700 m.
comp = {n: i for i, c in enumerate(nx.connected_components(net)) for n in c}
big = {}
for n in nodes: big.setdefault((round(n[0] / 0.005), round(n[1] / 0.005)), []).append(n)
best = {}
for n in nodes:
    gx, gy = round(n[0] / 0.005), round(n[1] / 0.005)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for m in big.get((gx + dx, gy + dy), []):
                if comp[m] == comp[n]: continue
                key = tuple(sorted((comp[n], comp[m]))); d = math.dist(n, m)
                if d < 0.007 and d < best.get(key, (9, None, None))[0]: best[key] = (d, n, m)
for d, n, m in best.values(): net.add_edge(n, m, w=5 * d)
def near(pt): return min(nodes, key=lambda n: (n[0] - pt.x) ** 2 + (n[1] - pt.y) ** 2)
def track(a, b): return nx.shortest_path(net, near(halts[a]), near(halts[b]), weight='w')
def node_xy(name): pt = halts[name]; return xy(pt.x, pt.y)
EXT = [
    # (line, from, to, [(OSM halt, id, English, Thai)]). The new stations are not
    # in OpenStreetMap yet, so they are drawn at the existing SRT halts on the
    # route and marked approximate; the final list may differ. The ids are this
    # file's own. Bangkok University has no halt to stand in for it, so it is
    # left off. The Siriraj spur's Taling Chan Floating Market stop likewise.
    ('SRT_DARKRED', 'Rangsit', 'Thammasat University',
     [('Khlong Nueng', 'RN11', 'Khlong Nueng', 'คลองหนึ่ง'), ('Chiang Rak', 'RN13', 'Chiang Rak', 'เชียงราก'),
      ('Thammasat University', 'RN14', 'Thammasat University Rangsit', 'มหาวิทยาลัยธรรมศาสตร์ ศูนย์รังสิต')]),
    ('SRT_LIGHTRED', 'Taling Chan Junction', 'Sala Ya',
     [('Ban Chimphli', 'RW03', 'Ban Chimphli', 'บ้านฉิมพลี'), ('Phutthamonthon Sai 2', 'RW04', 'Phutthamonthon Sai 2', 'พุทธมณฑลสาย 2'),
      ('Sala Thammasop', 'RW05', 'Sala Thammasop', 'ศาลาธรรมสพน์'), ('Sala Ya', 'RW06', 'Salaya', 'ศาลายา')]),
    ('SRT_LIGHTRED', 'Taling Chan Junction', 'Thonburi',
     [('Charan Sanitwong', 'RW07', 'Charan Sanitwong', 'จรัลสนิทวงศ์'), ('Thonburi', 'RW08', 'Thon Buri–Siriraj', 'ธนบุรี-ศิริราช')]),
]
for line, a, b, sts in EXT:
    t = track(a, b)
    segments.append(dict(line=line, d=path(t), km=round(km(t), 2), **RED_OPEN))
    for halt, code, en, th in sts:
        x, y = node_xy(halt)
        stations[code] = dict(id=code, en=en, th=th, x=x, y=y, lines=[line], approx=True, **RED_OPEN)

# ---- Brown Line: building only if the player approves it -------------------
# No stations are mapped yet. The route follows the roads it is planned on
# (Ngamwongwan, Prasert-Manukit (Kaset-Nawamin), Nawamin) from Khae Rai to
# Lam Sali, drawn dashed while it is built and marked approximate.
BROWN_ROADS = ('ถนนงามวงศ์วาน', 'ถนนประเสริฐมนูกิจ', 'ถนนนวมินทร์')
from shapely.ops import nearest_points
named = {n: [g for p, g in layer('roads', 14, bbox=(100.47, 13.74, 100.70, 13.89), pred=lambda p, n=n: p.get('name') == n)] for n in BROWN_ROADS}
def road_graph(geoms):
    G = nx.Graph()
    for g in geoms:
        for ln in ([g] if g.geom_type == 'LineString' else list(g.geoms)):
            c = [(round(x, 5), round(y, 5)) for x, y in ln.coords]
            for u, v in zip(c, c[1:]): G.add_edge(u, v, w=math.dist(u, v))
    ns = list(G.nodes)   # join carriageways and the pieces cut at tile edges
    for i, n in enumerate(ns):
        for m in ns[i + 1:]:
            if not G.has_edge(n, m) and math.dist(n, m) < 0.0008: G.add_edge(n, m, w=2 * math.dist(n, m))
    return G
def leg(name, a, b):
    G = road_graph(named[name]); ns = list(G.nodes)
    na = min(ns, key=lambda n: math.dist(n, a)); nb = min(ns, key=lambda n: math.dist(n, b))
    return nx.shortest_path(G, na, nb, weight='w')
U = {n: unary_union(named[n]) for n in BROWN_ROADS}
kaset = nearest_points(U[BROWN_ROADS[0]], U[BROWN_ROADS[1]])[0].coords[0]      # Kaset junction
nawamin = nearest_points(U[BROWN_ROADS[1]], U[BROWN_ROADS[2]])[1].coords[0]    # Kaset-Nawamin junction
kr = S['PK02']['coords']['geo']; ls = tuple(orange['ลำสาลี'])
br = [(kr['lon'], kr['lat'])] + leg(BROWN_ROADS[0], (kr['lon'], kr['lat']), kaset) + leg(BROWN_ROADS[1], kaset, nawamin) + leg(BROWN_ROADS[2], nawamin, ls) + [ls]
segments.append(dict(line='MRT_BROWN', d=path(br), km=round(km(br), 2), buildFlag='brown_line_building',
                     buildNews=EVENTS['brown_line_works']['headline'], approx=True))

# ---- interchanges: stations of different lines within 300 m ----------------
m300 = 0.3 / 111.32 * K
for s in stations.values():
    s['near'] = sorted(t['id'] for t in stations.values()
                       if t is not s and set(t['lines']) != set(s['lines']) and math.dist((s['x'], s['y']), (t['x'], t['y'])) < m300)

out = dict(
    _meta=dict(
        about='Bangkok rail map for the "Bangkok rail" view. Built by scripts/build_transit.py; do not edit by hand.',
        license='ODbL 1.0 (Open Database License). Derived from OpenStreetMap and Thai Open Transit.',
        attribution='© OpenStreetMap contributors · Thai Open Transit (ODbL) · Orange Line: Bangkok Metropolitan Administration GIS',
        quarters='open/from_q are game quarter indexes: 0 = 2026 Q2. -1 = before the term. A flag opens the item when the game sets it.',
        frame=dict(west=W_LON, east=E_LON, south=S_LAT, north=N_LAT),
    ),
    viewBox=f'0 0 1000 {H}',
    basemap=basemap,
    lines={k: dict(**v, color=COLORS[k]) for k, v in LINES.items()},
    segments=segments,
    stations=sorted(stations.values(), key=lambda s: s['id']),
    handover=dict(q=2, lines=['BTS_SUKHUMVIT', 'BTS_SILOM', 'BTS_GOLD'],
                  text='The cabinet takes up the handover of the Green and Gold lines from the BMA to the MRTA on 22 December 2026. BTSC keeps running the trains.'),
    # Opening after the count, in the MRTA's own dates.
    later=[dict(line='MRT_ORANGE', text='Orange Line west, Bang Khun Non to Thailand Cultural Centre', due='July 2030'),
           dict(line='MRT_PURPLE', text='Purple Line south, Tao Poon to Rat Burana', due='November 2030')],
    # Lines the cabinet decides on during the term (news events in events.json).
    pipeline=[dict(line='MRT_BROWN', name='Brown Line, Khae Rai to Lam Sali', flag='brown_line_approved', news=EVENTS['brown_line_cabinet']['headline'],
                   build='brown_line_building', due='Opens in 2032.', decide='goes to the cabinet in 2028'),
              dict(line='MRT_SILVER', name='Silver Line, Bang Na to Suvarnabhumi', flag='silver_line_approved', news=EVENTS['silver_grey_cabinet']['headline'],
                   due='Works start in 2030, and it opens in 2033.', decide='goes to the cabinet in 2028'),
              dict(line='MRT_GREY', name='Grey Line, Watcharaphon to Thong Lo', flag='grey_line_approved', news=EVENTS['silver_grey_cabinet']['headline'],
                   due='Works start in 2030.', decide='goes to the cabinet in 2028')],
    unitsPerKm=round(K / 111.32, 4),
)
json.dump(out, open(OUT, 'w'), ensure_ascii=False, separators=(',', ':'))
print(f'{OUT}: {os.path.getsize(OUT) / 1024:.0f} KB, {len(out["stations"])} stations, {len(segments)} segments')
