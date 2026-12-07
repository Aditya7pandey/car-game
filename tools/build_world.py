#!/usr/bin/env python3
"""
Build a real-world driving area for Sunset Drive from open, licensed data.

  python3 tools/build_world.py            # Big Sur / Bixby Creek (default)
  python3 tools/build_world.py --lat 36.37 --lon -121.90 --half 2500

Data sources (all free to use; attribution is shown in-game and in assets/CREDITS.md):
  * Elevation  : Terrain Tiles on AWS (Mapzen Terrarium) - USGS 3DEP / SRTM / GMTED etc.
  * Imagery    : USGS NAIP aerial photography (US public domain), via USGS National Map
  * Roads/bldg : OpenStreetMap contributors (ODbL)
  * Sky/texture: Poly Haven (CC0)
Requires: Python 3 + Pillow. Downloads are cached in assets/.cache.
"""
import argparse, io, json, math, os, random, sys, time, urllib.parse, urllib.request
import xml.etree.ElementTree as ET
from PIL import Image

ap = argparse.ArgumentParser()
ap.add_argument('--name', default='Big Sur Coast')
ap.add_argument('--lat', type=float, default=36.3700)
ap.add_argument('--lon', type=float, default=-121.9000)
ap.add_argument('--half', type=float, default=2500, help='half size of drivable square, metres')
ap.add_argument('--seg', type=int, default=500, help='height grid segments across the drivable area')
ap.add_argument('--outer', type=float, default=9000, help='half size of distant scenery, metres')
ap.add_argument('--out', default=os.path.join(os.path.dirname(__file__), '..', 'assets'))
A = ap.parse_args()

OUT = os.path.abspath(A.out)
WORLD = os.path.join(OUT, 'world'); TEX = os.path.join(OUT, 'tex'); CACHE = os.path.join(OUT, '.cache')
for d in (WORLD, TEX, CACHE): os.makedirs(d, exist_ok=True)
UA = {'User-Agent': 'SunsetDrive-worldbuilder/1.0'}

lat0, lon0 = A.lat, A.lon
phi = math.radians(lat0)
M_LAT = 111132.92 - 559.82 * math.cos(2 * phi) + 1.175 * math.cos(4 * phi)
M_LON = 111412.84 * math.cos(phi) - 93.5 * math.cos(3 * phi)
to_xz = lambda lat, lon: ((lon - lon0) * M_LON, -(lat - lat0) * M_LAT)
to_ll = lambda x, z: (lat0 - z / M_LAT, lon0 + x / M_LON)


def fetch(url, data=None, name=None, tries=4):
    key = name or urllib.parse.quote(url + (data or ''), safe='')[-180:]
    path = os.path.join(CACHE, key)
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return open(path, 'rb').read()
    for t in range(tries):
        try:
            req = urllib.request.Request(url, data=data.encode() if data else None, headers=UA)
            with urllib.request.urlopen(req, timeout=180) as r:
                b = r.read()
            open(path, 'wb').write(b)
            return b
        except Exception as e:
            print('  retry', t + 1, url[:90], e); time.sleep(2 + t * 3)
    raise RuntimeError('download failed: ' + url)


def log(*a): print('[world]', *a, flush=True)


# ---------------------------------------------------------------- elevation
def dem_grid(half, seg, zoom):
    n = 2 ** zoom
    def gpx(lat, lon):
        return ((lon + 180) / 360 * n * 256,
                (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n * 256)
    la_n, lo_w = to_ll(-half, -half); la_s, lo_e = to_ll(half, half)
    x0, y0 = gpx(la_n, lo_w); x1, y1 = gpx(la_s, lo_e)
    tiles = {}
    for tx in range(int(x0 // 256) - 1, int(x1 // 256) + 2):
        for ty in range(int(y0 // 256) - 1, int(y1 // 256) + 2):
            b = fetch(f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{zoom}/{tx}/{ty}.png', name=f'terr_{zoom}_{tx}_{ty}.png')
            tiles[(tx, ty)] = Image.open(io.BytesIO(b)).convert('RGB').load()
    def h_at(px, py):
        tx, ty = int(px // 256), int(py // 256)
        r, g, b = tiles[(tx, ty)][int(px) % 256, int(py) % 256]
        return r * 256 + g + b / 256 - 32768
    def bil(px, py):
        px -= 0.5; py -= 0.5
        ix, iy = math.floor(px), math.floor(py); fx, fy = px - ix, py - iy
        a, b, c, d = h_at(ix, iy), h_at(ix + 1, iy), h_at(ix, iy + 1), h_at(ix + 1, iy + 1)
        return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy
    out = []
    cell = 2 * half / seg
    for j in range(seg + 1):
        for i in range(seg + 1):
            lat, lon = to_ll(-half + i * cell, -half + j * cell)
            out.append(bil(*gpx(lat, lon)))
    log(f'elevation z{zoom}: {len(tiles)} tiles, grid {seg + 1}^2, min {min(out):.1f} max {max(out):.1f}')
    return out


def write_f32(path, arr):
    import array
    a = array.array('f', arr)
    if sys.byteorder != 'little': a.byteswap()
    open(path, 'wb').write(a.tobytes())


# ---------------------------------------------------------------- imagery
def naip(half, size, tiles, fname, q=84):
    img = Image.new('RGB', (size, size))
    ts = size // tiles
    for j in range(tiles):
        for i in range(tiles):
            la_n, lo_w = to_ll(-half + 2 * half * i / tiles, -half + 2 * half * j / tiles)
            la_s, lo_e = to_ll(-half + 2 * half * (i + 1) / tiles, -half + 2 * half * (j + 1) / tiles)
            bbox = f'{lo_w},{la_s},{lo_e},{la_n}'
            url = ('https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage?'
                   f'bbox={bbox}&bboxSR=4326&imageSR=4326&size={ts},{ts}&format=jpg&f=image')
            b = fetch(url, name=f'naip_{fname}_{i}_{j}.jpg')
            img.paste(Image.open(io.BytesIO(b)).convert('RGB').resize((ts, ts)), (i * ts, j * ts))
    img.save(os.path.join(WORLD, fname), quality=q, optimize=True, progressive=True)
    log('ortho', fname, size, f'{os.path.getsize(os.path.join(WORLD, fname)) / 1e6:.1f} MB')
    return img


# ---------------------------------------------------------------- OpenStreetMap
ROAD_TYPES = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'track'}


def osm(half):
    la_n, lo_w = to_ll(-half - 200, -half - 200); la_s, lo_e = to_ll(half + 200, half + 200)
    b = fetch(f'https://api.openstreetmap.org/api/0.6/map?bbox={lo_w},{la_s},{lo_e},{la_n}', name='osm_map.xml')
    root = ET.fromstring(b)
    nodes = {n.get('id'): to_xz(float(n.get('lat')), float(n.get('lon'))) for n in root.findall('node')}
    ways, buildings = [], []
    for w in root.findall('way'):
        t = {x.get('k'): x.get('v') for x in w.findall('tag')}
        nd = [n.get('ref') for n in w.findall('nd') if n.get('ref') in nodes]
        if len(nd) < 2: continue
        if t.get('highway') in ROAD_TYPES:
            ways.append({'id': w.get('id'), 'tags': t, 'nd': nd})
        elif 'building' in t:
            h = float(t.get('height', '0').split()[0] or 0) or float(t.get('building:levels', '1') or 1) * 3.2 + 1
            buildings.append({'pts': [[round(nodes[i][0], 1), round(nodes[i][1], 1)] for i in nd[:-1]], 'h': round(min(max(h, 3.5), 20), 1)})
    # merge ways of the same road into chains (shared end nodes)
    groups = {}
    for w in ways:
        k = w['tags'].get('ref') or w['tags'].get('name') or ('way' + w['id'])
        groups.setdefault(k, []).append(w)
    chains = []
    for k, ws in groups.items():
        segs = []  # each: list of (node, bridge_flag_of_following_segment)
        for w in ws:
            br = 1 if w['tags'].get('bridge') not in (None, 'no') else 0
            segs.append({'nd': list(w['nd']), 'br': [br] * (len(w['nd']) - 1), 'tags': w['tags']})
        while segs:
            c = segs.pop(0); changed = True
            while changed:
                changed = False
                for s in segs:
                    if s['nd'][0] == c['nd'][-1]: c['nd'] += s['nd'][1:]; c['br'] += s['br']
                    elif s['nd'][-1] == c['nd'][-1]: c['nd'] += s['nd'][::-1][1:]; c['br'] += s['br'][::-1]
                    elif s['nd'][-1] == c['nd'][0]: c['nd'] = s['nd'][:-1] + c['nd']; c['br'] = s['br'] + c['br']
                    elif s['nd'][0] == c['nd'][0]: c['nd'] = s['nd'][::-1][:-1] + c['nd']; c['br'] = s['br'][::-1] + c['br']
                    else: continue
                    segs.remove(s); changed = True; break
            chains.append((k, c))
    roads = []
    lim = half - 40
    for k, c in chains:
        t = c['tags']; hw = t.get('highway')
        pts = [nodes[i] for i in c['nd']]
        # clip to world: split into runs inside the square
        run, rbr = [], []
        def flush():
            if len(run) >= 2:
                L = sum(math.dist(run[i], run[i + 1]) for i in range(len(run) - 1))
                if L > (150 if hw == 'track' else 60):
                    surf = t.get('surface', '')
                    paved = hw in ('motorway', 'trunk', 'primary', 'secondary', 'tertiary') and surf not in ('unpaved', 'dirt', 'gravel', 'ground')
                    if surf in ('asphalt', 'paved', 'concrete'): paved = True
                    if surf in ('unpaved', 'dirt', 'gravel', 'ground', 'compacted') or hw == 'track': paved = False
                    roads.append({'name': t.get('name') or t.get('ref') or hw.title(), 'ref': t.get('ref'), 'hw': hw, 'paved': paved,
                                  'len': round(L), 'pts': [[round(p[0], 2), round(p[1], 2)] for p in run], 'br': rbr[:len(run) - 1]})
        for i, p in enumerate(pts):
            inside = abs(p[0]) < lim and abs(p[1]) < lim
            if inside:
                run.append(p)
                if len(run) > 1: rbr.append(c['br'][i - 1])
            else:
                flush(); run, rbr = [], []
        flush()
    roads.sort(key=lambda r: -r['len'])
    log('roads:', ', '.join(f"{r['name']} ({r['hw']}, {r['len']} m{', bridge' if any(r['br']) else ''})" for r in roads[:12]), f'... {len(roads)} total')
    bl = [b for b in buildings if all(abs(p[0]) < lim and abs(p[1]) < lim for p in b['pts'])]
    log('buildings:', len(bl))
    return roads, bl


# ---------------------------------------------------------------- Poly Haven
def polyhaven():
    files = {}
    for asset, maps in [('asphalt_02', ['diff', 'nor_gl']), ('dirt', ['diff', 'nor_gl']), ('aerial_grass_rock', ['diff'])]:
        for m in maps:
            url = f'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/{asset}/{asset}_{m}_1k.jpg'
            p = os.path.join(TEX, f'{asset}_{m}.jpg'); open(p, 'wb').write(fetch(url, name=f'ph_{asset}_{m}.jpg')); files[f'{asset}_{m}'] = p
    hdri = 'kloofendal_48d_partly_cloudy_puresky'
    open(os.path.join(TEX, 'sky_1k.hdr'), 'wb').write(fetch(f'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/{hdri}_1k.hdr', name='ph_sky_1k.hdr'))
    big = Image.open(io.BytesIO(fetch(f'https://dl.polyhaven.org/file/ph-assets/HDRIs/extra/Tonemapped%20JPG/{hdri}.jpg', name='ph_sky_tm.jpg'))).convert('RGB')
    big.resize((4096, 2048), Image.LANCZOS).save(os.path.join(TEX, 'sky_4k.jpg'), quality=82, optimize=True, progressive=True)
    big.resize((2048, 1024), Image.LANCZOS).save(os.path.join(TEX, 'sky_2k.jpg'), quality=82, optimize=True)
    # find the sun: brightest blob in a small copy
    sm = big.resize((512, 256)).convert('L'); px = sm.load()
    best = max(((px[x, y], x, y) for y in range(128) for x in range(512)))
    u, v = (best[1] + 0.5) / 512, 1 - (best[2] + 0.5) / 256
    ang, el = (u - 0.5) * 2 * math.pi, (v - 0.5) * math.pi
    sun = [math.cos(ang) * math.cos(el), math.sin(el), math.sin(ang) * math.cos(el)]
    log('sky + textures from Poly Haven, sun elevation %.0f deg' % math.degrees(el))
    return [round(s, 4) for s in sun]


# ---------------------------------------------------------------- main
seg, half = A.seg, A.half
cell = 2 * half / seg
H = dem_grid(half, seg, 14)
write_f32(os.path.join(WORLD, 'height.bin'), H)
oseg = 180
HO = dem_grid(A.outer, oseg, 11)
write_f32(os.path.join(WORLD, 'outer.bin'), HO)
naip(half, 4096, 4, 'ortho.jpg')
naip(half, 2048, 2, 'ortho_2k.jpg')
naip(A.outer, 2048, 2, 'outer.jpg', q=80)
roads, buildings = osm(half)
sun = polyhaven()

# pick a festival hub: flat land near the main road, away from the asphalt
def hgt(x, z):
    gx = min(max((x + half) / cell, 0), seg - 1e-3); gz = min(max((z + half) / cell, 0), seg - 1e-3)
    i, j = int(gx), int(gz); fx, fz = gx - i, gz - j; k = j * (seg + 1) + i
    return (H[k] * (1 - fx) + H[k + 1] * fx) * (1 - fz) + (H[k + seg + 1] * (1 - fx) + H[k + seg + 2] * fx) * fz
def road_dist(x, z):
    return min(math.hypot(x - p[0], z - p[1]) for r in roads for p in r['pts'][::1])
main = roads[0]
best = None
rnd = random.Random(3)
for p in main['pts'][::2]:
    for _ in range(10):
        a = rnd.random() * 6.283; d = 45 + rnd.random() * 90
        x, z = p[0] + math.cos(a) * d, p[1] + math.sin(a) * d
        if abs(x) > half - 300 or abs(z) > half - 300: continue
        h0 = hgt(x, z)
        if h0 < 8: continue
        dev = max(abs(hgt(x + math.cos(t) * 36, z + math.sin(t) * 36) - h0) for t in [k * 0.785 for k in range(8)])
        rd = road_dist(x, z)
        if rd < 40: continue
        score = dev + rd * 0.05 + math.hypot(x, z) * 0.004
        if best is None or score < best[0]: best = (score, x, z)
hub = [round(best[1], 1), round(best[2], 1)]
log('festival hub at', hub, 'height %.1f' % hgt(*hub))

meta = {
    'name': A.name, 'lat': lat0, 'lon': lon0, 'half': half, 'seg': seg, 'outerHalf': A.outer, 'outerSeg': oseg,
    'sun': sun, 'hub': hub, 'roads': roads, 'buildings': buildings,
    'credits': [
        'Elevation: Terrain Tiles on AWS (Mapzen/Linux Foundation) incl. USGS 3DEP, SRTM, GMTED2010 - registry.opendata.aws/terrain-tiles',
        'Aerial imagery: USGS National Agriculture Imagery Program (NAIP), public domain',
        'Roads & buildings: (c) OpenStreetMap contributors, ODbL - openstreetmap.org/copyright',
        'Sky & textures: Poly Haven (CC0) - polyhaven.com',
    ],
}
json.dump(meta, open(os.path.join(WORLD, 'world.json'), 'w'), separators=(',', ':'))
log('done ->', WORLD)
