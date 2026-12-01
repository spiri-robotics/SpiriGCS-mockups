#!/usr/bin/env python3
"""Build js/citadel-data.js: the mock world's Citadel Hill, Halifax.

Two sources, both lined up with real imagery:

- The hill and the fort come from SpiriDevelopmentKit's Gazebo model
  (gazebo/gz/models/citadel_hill), placed with the citadel-hill world's
  include pose, which was fitted to OpenStreetMap to within 2 m. Only the
  ground surfaces are kept (grass, gravel, roads, paths, retaining walls),
  as low-poly triangles, plus a 2.5 m height grid sampled from them.
- Everything around it (streets, buildings, parks, the harbour, piers) is
  OpenStreetMap (ODbL), fetched once from Overpass and cached.

World frame: metres, x east, y north, origin on the parade square (the
Gazebo world's origin and debug-map's), z up from the streets at the foot of
the hill (Gazebo z = -19.3). The real town slopes down to the harbour; here
it's flat at 0 and only the hill has height.

    python3 tools/build-citadel.py [path/to/citadel.dae] [osm-cache.json]

No dependencies beyond the standard library.
"""

import base64
import json
import math
import os
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DAE = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    ROOT, "..", "SpiriDevelopmentKit", "gazebo", "gz", "models", "citadel_hill", "meshes", "citadel.dae")
OSM = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "osm-citadel.json")
OUT = os.path.join(ROOT, "js", "citadel-data.js")

ORIGIN = (-63.58028, 44.6475)  # lng, lat: the parade square
M_LAT = 111320.0
M_LNG = M_LAT * math.cos(math.radians(ORIGIN[1]))
BOUNDS = (-850.0, 950.0, -650.0, 650.0)  # x0, x1, y0, y1
STREET_Z = -19.3  # Gazebo z of the streets round the hill

# Gazebo world include pose of the model, and the model's mesh scale.
POSE = (-366.81, -35.16, math.radians(-34.28))
SCALE = 1.034


def r1(v):
    return round(v, 1)


# ---- The Gazebo mesh --------------------------------------------------------

NS = {"c": "http://www.collada.org/2005/11/COLLADASchema"}

# Mesh parts by what they are on the ground. Everything else (the Cavalier's
# columns, windows and roofs, the ravelin roofs, the mast) is detail we draw
# from OSM footprints instead.
PART_KIND = {
    "Hill": "grass", "Grass_Outer": "grass", "Grass_Upper": "grass", "Grass_Ditch": "grass",
    "Parking_Grass": "grass", "_Triangle_South_Grass": "grass", "_Triangle_East_Grass": "grass",
    "_Triangle_West_Grass": "grass",
    "Ground_Upper": "gravel", "Ground_placa": "gravel", "Ramp_Dirt": "gravel",
    "OuterRoad": "road", "Road_Perimeter": "road", "Parking_Asphalt": "road", "Parking_Ramp": "road",
    "Parking_Pedestrian": "path", "Ramp_Stone": "path",
    "Wall_Inner": "wall", "Wall_Outer": "wall", "Wall_Ditch": "wall", "Arch_Main": "wall",
    "_Triangle_South_Wall": "wall", "_Triangle_East_Wall": "wall", "_Triangle_West_wall": "wall",
}


def mat4(text):
    v = [float(t) for t in text.split()]
    return [v[0:4], v[4:8], v[8:12], v[12:16]]


def mul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def mesh_triangles(path):
    root = ET.parse(path).getroot()
    geoms = {g.get("id"): g for g in root.iterfind(".//c:library_geometries/c:geometry", NS)}
    cy, sy = math.cos(POSE[2]), math.sin(POSE[2])

    def to_world(M, p):
        x = M[0][0] * p[0] + M[0][1] * p[1] + M[0][2] * p[2] + M[0][3]
        y = M[1][0] * p[0] + M[1][1] * p[1] + M[1][2] * p[2] + M[1][3]
        z = M[2][0] * p[0] + M[2][1] * p[1] + M[2][2] * p[2] + M[2][3]
        x, y = x * SCALE, y * SCALE
        return (cy * x - sy * y + POSE[0], sy * x + cy * y + POSE[1], z - STREET_Z)

    def tris_of(g):
        mesh = g.find("c:mesh", NS)
        srcs = {s.get("id"): [float(t) for t in s.find("c:float_array", NS).text.split()] for s in mesh.iterfind("c:source", NS)}
        pos = srcs[mesh.find("c:vertices/c:input[@semantic='POSITION']", NS).get("source")[1:]]
        for prim in mesh:
            tag = prim.tag.split("}")[1]
            if tag not in ("triangles", "polylist"):
                continue
            inputs = prim.findall("c:input", NS)
            stride = max(int(i.get("offset")) for i in inputs) + 1
            voff = int(next(i for i in inputs if i.get("semantic") == "VERTEX").get("offset"))
            idx = [int(t) for t in prim.find("c:p", NS).text.split()]
            counts = [3] * (len(idx) // (3 * stride)) if tag == "triangles" else [int(t) for t in prim.find("c:vcount", NS).text.split()]
            k = 0
            for n in counts:
                vs = [idx[(k + j) * stride + voff] for j in range(n)]
                k += n
                for j in range(1, n - 1):
                    yield [pos[3 * v:3 * v + 3] for v in (vs[0], vs[j], vs[j + 1])]

    out = []

    def walk(node, M):
        m = node.find("c:matrix", NS)
        if m is not None:
            M = mul(M, mat4(m.text))
        for ig in node.iterfind("c:instance_geometry", NS):
            name = ig.get("url")[1:].removesuffix("-mesh")
            kind = PART_KIND.get(name)
            if kind:
                for t in tris_of(geoms[ig.get("url")[1:]]):
                    out.append((kind, [to_world(M, p) for p in t]))
        for ch in node.iterfind("c:node", NS):
            walk(ch, M)

    ident = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
    for n in root.find(".//c:library_visual_scenes/c:visual_scene", NS).iterfind("c:node", NS):
        walk(n, ident)
    return out


def bary_z(t, x, y):
    (ax, ay, az), (bx, by, bz), (cx, cy, cz) = t
    d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
    if abs(d) < 1e-9:
        return None
    l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d
    l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d
    l3 = 1 - l1 - l2
    if min(l1, l2, l3) < -1e-6:
        return None
    return l1 * az + l2 * bz + l3 * cz


def build_hill(tris):
    ground = [(k, t) for k, t in tris if k != "wall"]
    # Spatial buckets for "what's the top surface here".
    B = 10.0
    buckets = {}
    for i, (_, t) in enumerate(ground):
        xs = [p[0] for p in t]
        ys = [p[1] for p in t]
        for bx in range(math.floor(min(xs) / B), math.floor(max(xs) / B) + 1):
            for by in range(math.floor(min(ys) / B), math.floor(max(ys) / B) + 1):
                buckets.setdefault((bx, by), []).append(i)

    def top(x, y):
        best = None
        for i in buckets.get((math.floor(x / B), math.floor(y / B)), ()):
            z = bary_z(ground[i][1], x, y)
            if z is not None and (best is None or z > best):
                best = z
        return best

    # Keep the ground you'd see from above; drop surfaces under others.
    kept = {"grass": [], "gravel": [], "road": [], "path": [], "wall": []}
    for k, t in ground:
        cx = sum(p[0] for p in t) / 3
        cy = sum(p[1] for p in t) / 3
        cz = sum(p[2] for p in t) / 3
        tz = top(cx, cy)
        if tz is None or cz >= tz - 0.3:
            kept[k].append(t)
    kept["wall"] = [t for k, t in tris if k == "wall"]

    # Height grid over the mesh, 2.5 m, in eighths of a metre.
    allx = [p[0] for _, t in ground for p in t]
    ally = [p[1] for _, t in ground for p in t]
    cell = 2.5
    x0 = math.floor(min(allx) / cell) * cell
    y0 = math.floor(min(ally) / cell) * cell
    nx = math.ceil((max(allx) - x0) / cell) + 1
    ny = math.ceil((max(ally) - y0) / cell) + 1
    grid = bytearray(nx * ny)
    zmax = 0
    for j in range(ny):
        for i in range(nx):
            z = top(x0 + i * cell, y0 + j * cell)
            if z is not None and z > 0:
                zmax = max(zmax, z)
                grid[j * nx + i] = max(0, min(255, round(z * 8)))
    print(f"hill: grid {nx}x{ny}, top {zmax:.1f} m; " + ", ".join(f"{k} {len(v)}" for k, v in kept.items()))
    flat = {k: [r1(c) for t in v for p in t for c in p] for k, v in kept.items()}
    return {
        "grid": {"x0": x0, "y0": y0, "cell": cell, "nx": nx, "ny": ny, "scale": 0.125,
                 "data": base64.b64encode(bytes(grid)).decode()},
        "tris": flat,
    }


# ---- OpenStreetMap -------------------------------------------------------------

def fetch_osm(path):
    if os.path.exists(path):
        return json.load(open(path))
    s, n = ORIGIN[1] + BOUNDS[2] / M_LAT - 0.002, ORIGIN[1] + BOUNDS[3] / M_LAT + 0.002
    w, e = ORIGIN[0] + BOUNDS[0] / M_LNG - 0.002, ORIGIN[0] + BOUNDS[1] / M_LNG + 0.002
    bb = f"({s:.4f},{w:.4f},{n:.4f},{e:.4f})"
    sel = ["way[highway]", "way[building]", "way[leisure]", "way[landuse]", "way[natural]",
           'way[amenity=parking]', "way[man_made]", "relation[building]", "relation[leisure]",
           'relation[natural=water]', 'way["building:part"]', 'relation["building:part"]']
    q = "[out:json][timeout:90];(" + "".join(s + bb + ";" for s in sel) + ");out geom;"
    req = urllib.request.Request("https://overpass-api.de/api/interpreter",
                                 data=urllib.parse.urlencode({"data": q}).encode(),
                                 headers={"User-Agent": "gcs-mockup-builder"})
    data = urllib.request.urlopen(req, timeout=180).read()
    open(path, "wb").write(data)
    return json.loads(data)


def xy(p):
    return ((p["lon"] - ORIGIN[0]) * M_LNG, (p["lat"] - ORIGIN[1]) * M_LAT)


def inside_bounds(x, y, pad=0.0):
    return BOUNDS[0] - pad <= x <= BOUNDS[1] + pad and BOUNDS[2] - pad <= y <= BOUNDS[3] + pad


def area(pts):
    return 0.5 * sum(pts[i][0] * pts[i - 1][1] - pts[i - 1][0] * pts[i][1] for i in range(len(pts)))


def simplify(pts, tol):
    """Douglas-Peucker on an open polyline."""
    if len(pts) < 3:
        return pts
    ax, ay = pts[0]
    bx, by = pts[-1]
    dx, dy = bx - ax, by - ay
    L = math.hypot(dx, dy) or 1e-9
    best, bi = -1, 0
    for i in range(1, len(pts) - 1):
        d = abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L
        if d > best:
            best, bi = d, i
    if best <= tol:
        return [pts[0], pts[-1]]
    return simplify(pts[:bi + 1], tol)[:-1] + simplify(pts[bi:], tol)


def simplify_ring(pts, tol):
    """Douglas-Peucker on a closed ring (no repeated end point), split at the
    vertex farthest from the first so neither half is degenerate."""
    if len(pts) <= 4:
        return pts
    far = max(range(len(pts)), key=lambda i: math.dist(pts[0], pts[i]))
    a = simplify(pts[: far + 1], tol)
    b = simplify(pts[far:] + [pts[0]], tol)
    return a[:-1] + b[:-1]


def ring_of(geom, tol=0.4):
    pts = [xy(p) for p in geom]
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts = pts[:-1]
    pts = simplify_ring(pts, tol)
    if len(pts) < 3:
        return None
    if area(pts) < 0:
        pts.reverse()  # counter-clockwise
    return [[r1(x), r1(y)] for x, y in pts]


def join_rings(members):
    """Outer member ways of a multipolygon, chained into closed rings."""
    segs = [[xy(p) for p in m["geometry"]] for m in members if m.get("role") == "outer" and m.get("geometry")]
    rings = []
    while segs:
        cur = segs.pop(0)
        changed = True
        while cur[0] != cur[-1] and changed:
            changed = False
            for i, s in enumerate(segs):
                if s[0] == cur[-1]:
                    cur += s[1:]
                elif s[-1] == cur[-1]:
                    cur += s[::-1][1:]
                else:
                    continue
                segs.pop(i)
                changed = True
                break
        rings.append(cur)
    return rings


def point_in(pts, x, y):
    c = False
    j = len(pts) - 1
    for i in range(len(pts)):
        xi, yi = pts[i]
        xj, yj = pts[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            c = not c
        j = i
    return c


def centroid(pts):
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


GROUND_OF = [
    # (tag, values, kind)
    ("natural", {"water"}, "water"),
    ("leisure", {"pitch", "track", "horse_riding"}, "pitch"),
    ("leisure", {"park", "garden", "common", "dog_park", "playground"}, "park"),
    ("landuse", {"grass", "flowerbed", "village_green"}, "park"),
    ("landuse", {"cemetery"}, "cemetery"),
    ("natural", {"wood"}, "wood"),
    ("landuse", {"forest"}, "wood"),
    ("natural", {"beach"}, "lot"),
    ("amenity", {"parking"}, "lot"),
    ("landuse", {"construction", "brownfield"}, "lot"),
    ("man_made", {"pier", "quay", "breakwater"}, "pier"),
]
# Draw order: big soft areas first, piers last.
ORDER = ["park", "cemetery", "wood", "pitch", "lot", "water", "pier"]

ROAD_W = {"primary": 13, "secondary": 12, "tertiary": 10, "primary_link": 8, "secondary_link": 8,
          "tertiary_link": 8, "residential": 8, "unclassified": 8, "living_street": 6, "service": 5,
          "pedestrian": 4}
CARS = {"primary", "secondary", "tertiary", "residential", "unclassified", "primary_link",
        "secondary_link", "tertiary_link", "living_street"}


def hash01(s):
    h = 2166136261
    for ch in str(s):
        h = ((h ^ ord(ch)) * 16777619) & 0xFFFFFFFF
    return h / 0xFFFFFFFF


def num(v):
    try:
        return float(str(v).split()[0].replace(",", "."))
    except (ValueError, IndexError):
        return None


LEVEL = 3.3


def heights(t, oid):
    """Top and bottom of a building or building part, in metres above its
    ground (OSM Simple 3D Buildings: height / building:levels, and
    min_height / building:min_level). Untagged buildings get 7-14 m."""
    h = num(t.get("height"))
    lv = num(t.get("building:levels"))
    roof = num(t.get("roof:levels")) or 0
    if h is None and lv is not None:
        h = (lv + roof) * LEVEL + (1 if lv > 0 else 0)
    lo = num(t.get("min_height"))
    if lo is None and num(t.get("building:min_level")) is not None:
        lo = num(t.get("building:min_level")) * LEVEL
    lo = lo or 0
    if h is None or h <= lo:
        h = max(lo + 3, 7 + hash01(oid) * 7) if h is None else lo + 3
    return h, lo


def drop_outlines(buildings):
    """Where a building is mapped in parts, the parts are its 3D shape: drop
    the outline (as 3D renderers of OSM do)."""
    parts = [b for b in buildings if b["part"]]
    out = []
    for b in buildings:
        if not b["part"] and any(point_in(b["pts"], *centroid(p["pts"])) for p in parts):
            continue
        out.append(b)
    for b in out:
        del b["part"], b["id"]
    return out


def build_osm(osm):
    els = osm["elements"]
    ground = []
    buildings = []
    roads = []
    coast = []
    graph = {}  # node id -> [(other, length)]
    node_xy = {}

    for e in els:
        t = e.get("tags", {})
        if e["type"] == "way" and "geometry" in e:
            g = e["geometry"]
            if t.get("natural") == "coastline":
                coast.append([xy(p) for p in g])
                continue
            hw = t.get("highway")
            if hw in ROAD_W and t.get("area") != "yes" and len(g) > 1:
                pts = [xy(p) for p in g]
                if not any(inside_bounds(x, y, 40) for x, y in pts):
                    continue
                pts = simplify_ring(pts[:-1], 0.6) + [pts[0]] if pts[0] == pts[-1] else simplify(pts, 0.6)
                roads.append({"cls": hw, "w": ROAD_W[hw], "name": t.get("name", ""),
                              "car": hw in CARS, "pts": [[r1(x), r1(y)] for x, y in pts]})
                if hw in CARS:
                    ids = e["nodes"]
                    for a, b, pa, pb in zip(ids, ids[1:], g, g[1:]):
                        A, Bp = xy(pa), xy(pb)
                        node_xy[a], node_xy[b] = A, Bp
                        L = math.dist(A, Bp)
                        graph.setdefault(a, []).append((b, L))
                        graph.setdefault(b, []).append((a, L))
                continue
            if hw:
                continue
        rings = []
        if e["type"] == "way" and "geometry" in e:
            if e["geometry"][0] == e["geometry"][-1]:
                rings = [ring_of(e["geometry"])]
        elif e["type"] == "relation":
            # Sites group separate buildings we already have as ways; a
            # 0-level building is the fort's outline (its hole, the parade,
            # isn't kept), drawn by the Gazebo mesh instead.
            if t.get("type") == "site" or t.get("building:levels") == "0":
                continue
            rings = [ring_of([{"lon": ORIGIN[0] + x / M_LNG, "lat": ORIGIN[1] + y / M_LAT} for x, y in r])
                     for r in join_rings(e.get("members", [])) if r[0] == r[-1]]
        rings = [r for r in rings if r]
        if not rings:
            continue
        if "building" in t or "building:part" in t:
            part = "building:part" in t and "building" not in t
            for r in rings:
                cx, cy = centroid(r)
                if not inside_bounds(cx, cy) or abs(area(r)) < (2 if part else 12):
                    continue
                h, lo = heights(t, e["id"])
                buildings.append({"pts": r, "h": r1(min(h, 150)), "min": r1(lo), "tone": int(hash01(-e["id"]) * 4),
                                  "name": t.get("name", ""), "part": part, "id": e["id"]})
            continue
        kind = next((k for tag, vals, k in GROUND_OF if t.get(tag) in vals), None)
        if not kind:
            continue
        for r in rings:
            if any(inside_bounds(x, y, 50) for x, y in r):
                ground.append({"kind": kind, "pts": r, "name": t.get("name", "")})

    n = len(buildings)
    buildings = drop_outlines(buildings)
    print(f"osm: {n - len(buildings)} building outlines replaced by their parts")
    ground.sort(key=lambda g: (ORDER.index(g["kind"]), -abs(area(g["pts"]))))

    # The harbour: the coast, chained north-east-wards (land on its left),
    # closed round the north-east corner of the map.
    chain = coast.pop(0)
    while coast:
        for i, c in enumerate(coast):
            if c[0] == chain[-1]:
                chain += c[1:]
            elif c[-1] == chain[0]:
                chain = c + chain[1:]
            else:
                continue
            coast.pop(i)
            break
        else:
            break
    x0, x1, y0, y1 = BOUNDS
    pad = 150
    harbour = [p for p in chain if x0 - pad <= p[0] <= x1 + pad and y0 - pad <= p[1] <= y1 + pad]
    harbour += [(x1 + pad, y1 + pad)]
    harbour = simplify_ring(harbour, 0.5)
    ground.insert([g["kind"] for g in ground].index("water") if any(g["kind"] == "water" for g in ground) else len(ground),
                  {"kind": "water", "pts": [[r1(x), r1(y)] for x, y in harbour], "name": "Halifax Harbour"})
    coastline = [[r1(x), r1(y)] for x, y in chain if inside_bounds(x, y, 60)]

    # Trees: scattered through parks, gardens, woods and cemeteries (OSM
    # doesn't map individual trees here), not on pitches or the hill.
    trees = []
    hill_park = next(g["pts"] for g in ground if g["name"] == "Citadel Hill")
    pitches = [g["pts"] for g in ground if g["kind"] == "pitch"]
    every = {"park": 260, "wood": 70, "cemetery": 150}
    for g in ground:
        if g["kind"] not in every or g["name"] in ("Citadel Hill", "Halifax North Common", "Halifax Central Common"):
            continue
        pts = g["pts"]
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        n = int(abs(area(pts)) / every[g["kind"]])
        for k in range(n * 3):
            if n <= 0:
                break
            x = min(xs) + hash01(f"{g['name']}{k}x{xs[0]}") * (max(xs) - min(xs))
            y = min(ys) + hash01(f"{g['name']}{k}y{ys[0]}") * (max(ys) - min(ys))
            if not inside_bounds(x, y) or not point_in(pts, x, y) or point_in(hill_park, x, y):
                continue
            if any(point_in(p, x, y) for p in pitches):
                continue
            s = hash01(f"{k}{x}")
            trees.append([r1(x), r1(y), r1(7 + s * 9), r1(2.5 + s * 2.6)])
            n -= 1
    # The Common's edges are lined with trees.
    for g in ground:
        if g["name"] not in ("Halifax North Common", "Halifax Central Common"):
            continue
        pts = g["pts"]
        for i in range(len(pts)):
            (ax, ay), (bx, by) = pts[i - 1], pts[i]
            L = math.hypot(bx - ax, by - ay)
            for s in range(0, int(L), 14):
                x, y = ax + (bx - ax) * s / L, ay + (by - ay) * s / L
                if inside_bounds(x, y) and not any(point_in(p, x, y) for p in pitches):
                    q = hash01(f"{x}{y}")
                    trees.append([r1(x), r1(y), r1(8 + q * 7), r1(3 + q * 2)])

    print(f"osm: {len(ground)} ground areas, {len(buildings)} buildings, {len(roads)} roads, {len(trees)} trees")
    return ground, buildings, roads, trees, coastline, graph, node_xy


def route(graph, node_xy, waypoints):
    """A loop through the waypoints along drivable streets (Dijkstra)."""
    import heapq

    def nearest(p):
        return min(node_xy, key=lambda n: math.dist(node_xy[n], p))

    def path(a, b):
        dist = {a: 0}
        prev = {}
        q = [(0, a)]
        while q:
            d, u = heapq.heappop(q)
            if u == b:
                break
            if d > dist[u]:
                continue
            for v, L in graph.get(u, ()):
                if d + L < dist.get(v, 1e18):
                    dist[v] = d + L
                    prev[v] = u
                    heapq.heappush(q, (d + L, v))
        out = [b]
        while out[-1] != a:
            out.append(prev[out[-1]])
        return out[::-1]

    nodes = [nearest(p) for p in waypoints]
    full = []
    for a, b in zip(nodes, nodes[1:] + nodes[:1]):
        full += path(a, b)[:-1]
    # Drop dead-end spurs (there and straight back) the router took.
    changed = True
    while changed:
        changed = False
        for i in range(2, len(full)):
            if full[i - 2] == full[i]:
                del full[i - 1:i + 1]
                changed = True
                break
    pts = simplify_ring([node_xy[n] for n in full], 0.8)
    return [[r1(x), r1(y)] for x, y in pts]


def main():
    tris = mesh_triangles(DAE)
    hill = build_hill(tris)
    ground, buildings, roads, trees, coast, graph, node_xy = build_osm(fetch_osm(OSM))
    # The convoy's loop: downtown, between the hill and the harbour
    # (Sackville, Lower Water, Duke, Brunswick).
    convoy = route(graph, node_xy, [(300, -260), (660, -150), (640, 140), (320, 190), (250, -40)])
    data = {
        "origin": ORIGIN,
        "bounds": dict(zip(("x0", "x1", "y0", "y1"), BOUNDS)),
        "hill": hill,
        "ground": ground,
        "buildings": buildings,
        "roads": roads,
        "trees": trees,
        "coast": coast,
        "convoy": convoy,
    }
    js = ("// Generated by tools/build-citadel.py: Citadel Hill, Halifax, from\n"
          "// SpiriDevelopmentKit's Gazebo model (the hill) and OpenStreetMap (the rest,\n"
          "// © OpenStreetMap contributors, ODbL). Don't edit; rebuild.\n"
          "GCS.citadel = " + json.dumps(data, separators=(",", ":")) + ";\n")
    open(OUT, "w").write(js)
    print(f"wrote {OUT} ({len(js) / 1024:.0f} KiB)")


if __name__ == "__main__":
    main()
