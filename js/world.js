// The mock world: Citadel Hill in Halifax and the streets round it (the
// Common to the west, downtown and the harbour to the east), six Mu's and
// three PTZ security cameras, a ground team on TAK, a convoy, people to be
// found, persistent tasks, and a small simulator that runs it all and
// raises alerts. Nothing here talks to zenoh; it stands in for what
// SpiriSynq would deliver.
//
// The place is real and lines up with satellite imagery: the hill and fort
// are sampled from SpiriDevelopmentKit's Gazebo model, everything else is
// OpenStreetMap (js/citadel-data.js, built by tools/build-citadel.py). The
// origin is the parade square, as in the Gazebo world and debug-map.
//
// Heights: z is metres above the streets at the foot of the hill (the real
// town slopes down to the harbour; here it's flat and only the hill rises,
// to 19 m on the parade and 27 m on the ramparts). A robot's `alt` is its
// height above the ground under it, as it would report; W.zOf(r) is where it
// is in the world.
//
// Robots have a kind: "mu" (flies) or "ptz" (a fixed pan/tilt/zoom camera).
// Both are robots: they can be selected, remoted into, and back tasks.

(function () {
  const { rng, clamp, angDiff, dist, D2R } = GCS.util;
  const R = rng(7);
  const rand = (a, b) => a + (b - a) * R();
  const C = GCS.citadel;
  // The other world (?world=snow): the same simulator over snow and spruce,
  // flying Tau. What differs is set at the foot of this file.
  const SNOW = GCS.worldId === "snow";

  const W = (GCS.world = {
    t: 0,
    bounds: C.bounds,
    // The parade square, east of the Cavalier Building.
    home: { x: 45, y: -15 },
    robots: [],
    people: [],
    tak: [],
    cars: [],
    detections: [],
    // How a detection ages: it greys out after DET_FADE seconds (nobody has
    // seen the subject since) and leaves the map after DET_EXPIRE, so a long
    // shift doesn't bury the map in things that were true half an hour ago.
    DET_FADE: 60,
    DET_EXPIRE: 1800,
    // Losing someone: once nobody has seen them for LOST_AFTER seconds,
    // where they are is no longer a point. It is a circle around the last
    // sighting that grows at the pace they were going, until the search is
    // hopeless at LOST_MAX. (A person follows streets rather than spreading
    // out as a disc, so the truthful shape is smaller than this; the roads
    // are in the data if we ever want to draw it properly.)
    // Longer than it was: a camera now loses sight of somebody under trees
    // for a few seconds at a time as a matter of course, and treating every
    // one of those as a lost subject sent the aircraft off to search for
    // a child who was directly below it.
    LOST_AFTER: 40,
    // The circle grows at the speed the subject was last seen moving, not
    // at a flat walking pace. Somebody ambling under a tree does not become
    // a two-hundred-metre search area because the canopy closed over them.
    LOST_MIN_SPEED: 0.35,
    LOST_MAX: 400,
    markers: [],
    alerts: [],
    areas: [],
    chargeRate: 0.8, // %/s on the pad: mocked ~10x fast so rotation shows
  });

  // ---- Terrain ----------------------------------------------------------

  // The hill: a 2.5 m height grid, bilinear between samples; 0 off it.
  const G = C.hill.grid;
  const HZ = Uint8Array.from(atob(G.data), (c) => c.charCodeAt(0));
  const gz = (i, j) => (i < 0 || j < 0 || i >= G.nx || j >= G.ny ? 0 : HZ[j * G.nx + i] * G.scale);
  W.groundZ = function (x, y) {
    const u = (x - G.x0) / G.cell;
    const v = (y - G.y0) / G.cell;
    if (u < -1 || v < -1 || u > G.nx || v > G.ny) return 0;
    const i = Math.floor(u);
    const j = Math.floor(v);
    const fu = u - i;
    const fv = v - j;
    return (gz(i, j) * (1 - fu) + gz(i + 1, j) * fu) * (1 - fv) + (gz(i, j + 1) * (1 - fu) + gz(i + 1, j + 1) * fu) * fv;
  };
  // Where the ground isn't flat, and how high it gets (for ray casts).
  W.hillBox = { x0: G.x0, y0: G.y0, x1: G.x0 + G.nx * G.cell, y1: G.y0 + G.ny * G.cell, z1: Math.max(...HZ) * G.scale };
  // The hill's ground as low-poly triangles by surface (grass, gravel, road,
  // path, wall), flat [x, y, z, ...] in threes; walls are the retaining
  // walls of the ditch and ramparts.
  W.hill = C.hill.tris;

  // A polyline widened into a polygon.
  function ribbon(line, w) {
    const L = [];
    const Rt = [];
    for (let i = 0; i < line.length; i++) {
      const a = line[Math.max(0, i - 1)];
      const b = line[Math.min(line.length - 1, i + 1)];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const n = Math.hypot(dx, dy) || 1;
      const nx = -dy / n;
      const ny = dx / n;
      L.push([line[i][0] + (nx * w) / 2, line[i][1] + (ny * w) / 2]);
      Rt.push([line[i][0] - (nx * w) / 2, line[i][1] - (ny * w) / 2]);
    }
    return L.concat(Rt.reverse());
  }
  const rect = (x0, y0, x1, y1) => [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];

  // Flat ground layers, drawn in this order on the map and in the camera:
  // parks, pitches, lots, water and piers from OSM, then the streets.
  W.ground = C.ground.map((g) => ({ kind: g.kind, pts: g.pts, name: g.name }));
  // Streets: { pts, w, cls, name, car }. `car`: drivable (traffic and the
  // convoy use these); the rest are service roads and pedestrian streets.
  W.roads = C.roads;
  for (const r of W.roads) W.ground.push({ kind: "road", pts: ribbon(r.pts, r.w), line: r.pts });
  W.ground.push({ kind: "pad", pts: rect(W.home.x - 16, W.home.y - 16, W.home.x + 16, W.home.y + 16), z: W.groundZ(W.home.x, W.home.y) });
  W.coast = C.coast;

  // Buildings: OSM footprints and building parts, from `min` to `h` metres
  // above `base` (the lowest ground under them). x, y, w, d is the bounding box, for quick tests.
  W.buildings = C.buildings.map((b) => {
    const xs = b.pts.map((p) => p[0]);
    const ys = b.pts.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return {
      pts: b.pts,
      h: b.h, // top, above its ground
      min: b.min ?? 0, // bottom of a building part (OSM min_height)
      tone: b.tone,
      name: b.name,
      base: Math.min(...b.pts.map(([x, y]) => W.groundZ(x, y))),
      x: (x0 + x1) / 2,
      y: (y0 + y1) / 2,
      w: x1 - x0,
      d: y1 - y0,
    };
  });

  // Roof heights on a 4 m grid: the world z of the tallest roof over each
  // cell, 0 where nothing is built. Lets a drone ask cheaply what's under it
  // and ahead of it (see "Clear of buildings" in W.step).
  const RG = { cell: 4, x0: C.bounds.x0, y0: C.bounds.y0 };
  RG.nx = Math.ceil((C.bounds.x1 - RG.x0) / RG.cell);
  RG.ny = Math.ceil((C.bounds.y1 - RG.y0) / RG.cell);
  RG.z = new Float32Array(RG.nx * RG.ny);
  {
    const inside = (pts, x, y) => {
      let c = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i];
        const [xj, yj] = pts[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
      }
      return c;
    };
    const q = RG.cell / 2;
    for (const b of W.buildings) {
      const top = b.base + b.h;
      const i0 = Math.max(0, Math.floor((b.x - b.w / 2 - RG.x0) / RG.cell));
      const i1 = Math.min(RG.nx - 1, Math.floor((b.x + b.w / 2 - RG.x0) / RG.cell));
      const j0 = Math.max(0, Math.floor((b.y - b.d / 2 - RG.y0) / RG.cell));
      const j1 = Math.min(RG.ny - 1, Math.floor((b.y + b.d / 2 - RG.y0) / RG.cell));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const k = j * RG.nx + i;
          if (RG.z[k] >= top) continue;
          const cx = RG.x0 + (i + 0.5) * RG.cell;
          const cy = RG.y0 + (j + 0.5) * RG.cell;
          // The cell's centre or any corner inside the footprint counts.
          if (inside(b.pts, cx, cy) || inside(b.pts, cx - q, cy - q) || inside(b.pts, cx + q, cy - q) || inside(b.pts, cx - q, cy + q) || inside(b.pts, cx + q, cy + q)) RG.z[k] = top;
        }
      }
    }
  }
  W.roofZ = function (x, y) {
    const i = Math.floor((x - RG.x0) / RG.cell);
    const j = Math.floor((y - RG.y0) / RG.cell);
    return i < 0 || j < 0 || i >= RG.nx || j >= RG.ny ? 0 : RG.z[j * RG.nx + i];
  };
  // The lowest a drone may be right now (world z) to pass over the roofs
  // under it and on its track with CLEAR_M to spare: a roof still some way
  // off only asks for the height from which it can climb there in time.
  const CLEAR_M = 10; // metres over a roof
  const CLEAR_CLIMB = 6; // m/s it can climb to get there
  const CLEAR_SIDE = 6; // metres either side of its track
  const CLEAR_UP = 9; // m/s at most, when a roof turns up late
  W.clearZ = function (r) {
    const v = Math.hypot(r.vx, r.vy);
    const ux = v > 0.5 ? r.vx / v : 0;
    const uy = v > 0.5 ? r.vy / v : 0;
    const ahead = Math.min(140, v * 14);
    let need = 0;
    for (let d = 0; d <= ahead; d += RG.cell) {
      const lead = CLEAR_CLIMB * Math.max(0, d / Math.max(v, 0.5) - 1);
      // Only what's ahead counts to the sides: passing a tower isn't a
      // reason to climb over it.
      for (const s of d < CLEAR_SIDE ? [0] : [0, -CLEAR_SIDE, CLEAR_SIDE]) {
        const top = W.roofZ(r.x + ux * d - uy * s, r.y + uy * d + ux * s);
        if (top > 0) need = Math.max(need, top + CLEAR_M - lead);
      }
    }
    return need;
  };

  // Trees: parks, gardens, cemeteries and the Common's edges.
  W.trees = C.trees.map(([x, y, h, r]) => ({ x, y, h, r, z: W.groundZ(x, y) }));

  // Can a camera at a see b? A straight line between them, stepped every
  // 1.5 m, with nothing on it: no roof above the line (W.roofZ) and no tree
  // canopy around it. The first 2 m and the last 1.5 m don't count, so a
  // camera isn't blocked by its own mast or roof, nor a person by the wall
  // they're standing beside. Detections use it: a camera only detects what
  // it has a clear line to.
  const TG = new Map();
  const TCELL = 12;
  for (const t of W.trees) {
    const k = `${Math.floor(t.x / TCELL)},${Math.floor(t.y / TCELL)}`;
    if (!TG.has(k)) TG.set(k, []);
    TG.get(k).push(t);
  }
  // The highest leaf and the highest thing of any kind: a line of sight
  // above these has nothing left to hit and need not be walked.
  W.treeTop = Math.max(0, ...W.trees.map((t) => t.z + t.h * 0.62 + t.r * 1.2 * (SNOW ? 1.7 : 1)));
  W.coverTop = Math.max(W.treeTop, ...W.buildings.map((b) => b.base + b.h));

  // ---- Plant health -----------------------------------------------------
  //
  // What a multispectral camera would read off the ground: NDVI, roughly
  // -0.1 (water) to 0.9 (dense healthy canopy). Made up, but made up the
  // same way every time and with structure a survey can find: most trees
  // are well, about one in ten is stressed and a few are dead, and the
  // grass has worn and dry patches.
  const hash = (a, b) => {
    const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
    return v - Math.floor(v);
  };
  W.treeHealth = function (t) {
    const h = hash(Math.round(t.x), Math.round(t.y));
    if (h < 0.035) return 0.16 + h * 2; // dead or dying
    if (h < 0.13) return 0.36 + (h - 0.035) * 1.4; // stressed
    return 0.74 + hash(t.y, t.x) * 0.14;
  };
  const GREEN = { park: 0.68, cemetery: 0.62, wood: 0.78, pitch: 0.52, grass: 0.66, water: -0.05 };
  const inPoly = (pts, x, y) => {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  W.ndviAt = function (x, y) {
    // Under a crown the camera reads the crown.
    for (const k of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
      const cell = TG.get(`${Math.floor(x / TCELL) + (k % 3) - 1},${Math.floor(y / TCELL) + Math.floor(k / 3) - 1}`);
      if (!cell) continue;
      for (const t of cell) if (Math.hypot(t.x - x, t.y - y) < t.r) return W.treeHealth(t);
    }
    let base = 0.06;
    for (const g of GCS.citadel.ground) if (GREEN[g.kind] != null && inPoly(g.pts, x, y)) base = GREEN[g.kind];
    if (base < 0.3) return base;
    // Slow variation across the grass, and worn patches where it dips.
    const drift = Math.sin(x * 0.021 + 1.3) * Math.sin(y * 0.017 + 0.4) * 0.08;
    const patch = Math.sin(x * 0.047 + 2.1) * Math.sin(y * 0.053 + 5.2);
    return Math.max(0.14, base + drift - (patch > 0.72 ? (patch - 0.72) * 1.6 : 0));
  };
  // What a plant-health survey has read so far, on a 12 m grid. Kept on the
  // world and not on the task, so the map outlives the survey that made it.
  W.HEALTH_CELL = 12;
  W.health = new Map();
  // The map's colours for a reading, the same ramp the camera view uses.
  const RAMP = [
    [0.12, 150, 30, 30], [0.3, 215, 60, 40], [0.45, 245, 160, 60], [0.58, 240, 225, 110], [0.7, 150, 205, 95], [0.8, 60, 160, 70], [0.9, 15, 105, 50],
  ];
  W.healthColour = function (v, alpha = 0.78) {
    if (v < 0.12) return `rgba(120,120,124,${alpha * 0.55})`;
    let i = 1;
    while (i < RAMP.length - 1 && RAMP[i][0] < v) i++;
    const [a, b] = [RAMP[i - 1], RAMP[i]];
    const f = Math.min(1, Math.max(0, (v - a[0]) / (b[0] - a[0] || 1)));
    const c = [1, 2, 3].map((k) => Math.round(a[k] + (b[k] - a[k]) * f));
    return `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
  };
  W.healthBand = (v) => (v < 0.12 ? "none" : v < 0.3 ? "bare" : v < 0.56 ? "stressed" : "healthy");
  // The share of each kind over an area, of the plant cells read so far.
  W.healthSummary = function (a) {
    const n = { healthy: 0, stressed: 0, bare: 0 };
    let read = 0;
    for (const c of W.health.values()) {
      if (!W.inArea(a, c.x, c.y)) continue;
      read++;
      const b = W.healthBand(c.v);
      if (b !== "none") n[b]++;
    }
    const plants = n.healthy + n.stressed + n.bare || 1;
    return { read, total: a.healthCells ?? 0, healthy: n.healthy / plants, stressed: n.stressed / plants, bare: n.bare / plants };
  };
  const inCanopy = (x, y, z) => {
    const ci = Math.floor(x / TCELL);
    const cj = Math.floor(y / TCELL);
    for (let j = cj - 1; j <= cj + 1; j++) {
      for (let i = ci - 1; i <= ci + 1; i++) {
        for (const t of TG.get(`${i},${j}`) ?? []) {
          const dx = (x - t.x) / t.r;
          const dy = (y - t.y) / t.r;
          const dz = (z - (t.z + t.h * 0.62)) / (t.r * 1.2);
          if (SNOW) {
            // Spruce are drawn as cones, 3.4 high for 1 across the base,
            // point up: 1.7 above and below the middle. The detector went
            // on treating them as the balls the town's trees are, which
            // are 40% shorter and miss the wide skirt at the bottom, so it
            // saw people through the lower half of every tree the picture
            // showed in the way. Same shape as the picture now.
            if (dz > -1.7 && dz < 1.7 && dx * dx + dy * dy < ((1.7 - dz) / 3.4) ** 2) return true;
            continue;
          }
          if (dx * dx + dy * dy + dz * dz < 1) return true;
        }
      }
    }
    return false;
  };
  W.clearView = function (ax, ay, az, bx, by, bz) {
    return W.sightQuality(ax, ay, az, bx, by, bz) > 0;
  };

  // How well a camera at a can see b, from 0 (nothing) to 1 (clear).
  // A building is opaque: a roof on the line and there is no view at all.
  // Foliage is not. It used to be treated the same way, and the result was
  // that a person under trees was either reported at full confidence or not
  // reported at all, flickering between the two as the drone moved. Here the
  // canopy on the line is counted instead, and what comes back is a fraction
  // of the subject the camera can actually make out, which is what a
  // detector would have to work from.
  W.sightQuality = function (ax, ay, az, bx, by, bz) {
    const len = Math.hypot(bx - ax, by - ay, bz - az);
    let n = 0;
    let leaf = 0;
    for (let d = 2; d < len - 1.5; d += 1.5) {
      const f = d / len;
      const x = ax + (bx - ax) * f;
      const y = ay + (by - ay) * f;
      const z = az + (bz - az) * f;
      if (W.roofZ(x, y) > z) return 0;
      n++;
      if (inCanopy(x, y, z)) leaf++;
    }
    if (!n) return 1;
    // A metre and a half of leaves is a branch to see past; ten metres of it
    // is a tree. The fall-off is steep rather than linear for that reason.
    return clamp(1 - (leaf / n) * 3.2, 0, 1);
  };

  // How much of somebody a camera at a can actually see, 0 to 1.
  //
  // Detection used to go by sightQuality above: one line to the middle of
  // the subject, graded by how much leaf it passed through. The picture on
  // the screen is drawn from the same trees as solid shapes, so the two
  // disagreed all the time: the detector said "67% in view" down a line
  // that went through the edge of a canopy, and the photo it sent with the
  // question was the top of a tree. A detection that cannot show what it
  // detected is not one.
  //
  // So this asks the picture's question instead. Nine points over the body
  // (feet, middle, head; left, centre, right), a line to each, and a tree
  // or a roof on the line blocks it, the way it does on screen. What comes
  // back is the share of them the camera has a clear line to, and whatever
  // that says is in view is in the photo.
  //
  // Two answers, because there are two kinds of camera. `clear` is lines
  // with nothing on them: what a daylight camera can use. `warm` adds the
  // lines that only clip the thin edge of a crown, where a daylight camera
  // gets dapple and a thermal one gets a warm patch showing between cold
  // leaves. The thermal picture draws foliage the same way, thin enough to
  // glow through, so its photo shows what it says it found too.
  // (Not through spruce: a conifer's crown is dense to the trunk, and the
  // thermal picture of the snow world draws it solid. With 2.5 m allowed,
  // one thermal sighting in sixteen there had nobody in the photo.)
  const THIN_LEAF = SNOW ? 0 : 2.5; // metres of crown a warm body still shows through
  W.bodyView = function (ax, ay, az, p, kind) {
    const gz = W.groundZ(p.x, p.y);
    const tall = kind === "Vehicle" ? 1.5 : kind === "Animal" ? 0.55 : p.child ? 1.24 : 1.72;
    const half = kind === "Vehicle" ? 1.4 : kind === "Animal" ? 0.3 : 0.18;
    // Across the line of sight, so the three columns are the body's width
    // as the camera sees it.
    const d = Math.hypot(p.x - ax, p.y - ay) || 1;
    const sx = (-(p.y - ay) / d) * half;
    const sy = ((p.x - ax) / d) * half;
    // Trunks too, the ones right beside them: somebody standing against a
    // tree is behind it from one side, and the picture shows the tree.
    const trunks = [];
    // (Not for cars: a trunk does not hide one, and there can be two
    // thousand of them.)
    if (kind !== "Vehicle") {
      for (const k of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
        const cell = TG.get(`${Math.floor(p.x / TCELL) + (k % 3) - 1},${Math.floor(p.y / TCELL) + Math.floor(k / 3) - 1}`);
        if (cell) for (const t of cell) if (Math.hypot(t.x - p.x, t.y - p.y) < 5) trunks.push(t);
      }
    }
    const behindTrunk = (bx, by, bz) => {
      const dx = ax - bx;
      const dy = ay - by;
      const L = Math.hypot(dx, dy) || 1;
      for (const t of trunks) {
        // Closest the line gets to the trunk, on the camera's side of them.
        // Standing in it, which the walkers' routes do allow: hidden from
        // every side.
        if (Math.hypot(t.x - bx, t.y - by) < 0.38 && bz < t.z + t.h * 0.56) return true;
        const along = ((t.x - bx) * dx + (t.y - by) * dy) / L;
        if (along <= 0) continue;
        const off = Math.abs((t.x - bx) * dy - (t.y - by) * dx) / L;
        const z = bz + ((az - bz) * along) / L;
        if (off < 0.38 && z < t.z + t.h * 0.56) return true;
      }
      return false;
    };
    let clear = 0;
    let warm = 0;
    // A car is a box: three lines across its roof say as much as nine.
    const ups = kind === "Vehicle" ? [0.9] : [0.15, 0.5, 0.9];
    for (const side of [-1, 0, 1]) {
      for (const up of ups) {
        const bx = p.x + sx * side;
        const by = p.y + sy * side;
        if (trunks.length && behindTrunk(bx, by, gz + tall * up)) continue;
        const leaf = leafOnLine(ax, ay, az, bx, by, gz + tall * up);
        if (leaf === 0) clear++;
        if (leaf <= THIN_LEAF) warm++;
      }
    }
    const n = ups.length * 3;
    return { clear: clear / n, warm: warm / n };
  };
  // Metres of tree crown on the line, or Infinity for a roof. Gives up
  // once it is past what anything could see through.
  function leafOnLine(ax, ay, az, bx, by, bz) {
    const len = Math.hypot(bx - ax, by - ay, bz - az);
    const STEP = 0.6;
    let leaf = 0;
    // From the subject outward: what hides somebody is nearly always the
    // tree they are standing under, so the blocked lines stop early. Fine
    // steps while there could be leaves, long ones once the line is above
    // the trees and only a building could be in the way.
    // Leaves are checked from right beside the subject: some crowns come
    // down to head height, and somebody standing in the edge of one is in
    // it. Roofs from a metre out, so a person is not hidden by the wall
    // they are standing against.
    for (let d = 0.3; d < len - 2; ) {
      const f = 1 - d / len;
      const x = ax + (bx - ax) * f;
      const y = ay + (by - ay) * f;
      const z = az + (bz - az) * f;
      if (z > W.coverTop) break; // above every roof and tree from here up
      if (d >= 1 && W.roofZ(x, y) > z) return Infinity;
      if (z > W.treeTop) {
        d += 2.4;
        continue;
      }
      if (inCanopy(x, y, z) && (leaf += STEP) > THIN_LEAF) return leaf;
      d += STEP;
    }
    return leaf;
  }

  // Where a robot is in the world. Its ground follows the terrain smoothly
  // (r.gz), as a drone holding height above ground would, not stepping up
  // a rampart wall the instant it crosses it.
  W.zOf = (r) => (r.gz ?? W.groundZ(r.x, r.y)) + r.alt;

  // ---- Robots -----------------------------------------------------------

  const COLORS = ["#4cc3ff", "#b38cff", "#ff9b5e", "#5bd6b0", "#f2d14b", "#ff6fa8", "#a9c1d6", "#d8c79a", "#9fd3c7", "#e7e7e7", "#8fe36a"];

  // Robots go by their full path on the network: <namespace>/<hostname>.
  // Here every robot is the simulator's, so it's sim/mu-1, sim/cam-mast.
  W.NS = "sim";
  function robot(host, o) {
    const id = `${W.NS}/${host}`;
    const r = {
      id,
      name: id,
      kind: "mu",
      color: COLORS[W.robots.length],
      x: 0,
      y: 0,
      alt: 0,
      hdg: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      battery: 100,
      drain: 0.06,
      link: 100,
      mode: "LOITER",
      task: "",
      mission: null, // { name, path, idx, alt, loop, speed }
      hold: null,
      target: null,
      orbit: null,
      look: null, // { x, y }: keep the camera on this point
      area: null, // id of the task it backs
      role: null, // its part in that command
      controller: null, // null (autonomous), "OP-1" (you), or another operator
      gimbal: -30,
      zoom: 1,
      flags: {},
      trail: [],
      trailT: 0,
      home: { x: W.home.x, y: W.home.y },
      ...o,
    };
    if (!r.hold) r.hold = { x: r.x, y: r.y, alt: r.alt };
    r.gz = W.groundZ(r.x, r.y);
    W.robots.push(r);
    return r;
  }

  // Places the scenario uses.
  const PLACES = {
    ferry: { x: 700, y: 268 }, // Halifax ferry terminal, on the waterfront
    // The Common's north fields, for a survey.
    common: [[-800, 30], [-440, 30], [-440, 270], [-800, 270]],
    // Round the glacis, inside the ring road and outside the ditch.
    perimeter: [[254, -183], [30, -268], [-165, -203], [-285, 120], [-265, 154], [-34, 157], [137, 105], [187, -4]],
    // Offshore along the downtown waterfront, past the wharves.
    waterfront: [[650, 360], [720, 280], [770, 200], [810, 120], [830, 40], [850, -40], [860, -110], [890, -230]],
  };
  W.PLACES = PLACES;

  // mu-1 and mu-2 start on tasks (seeded at the bottom of the file).
  robot("mu-1", {
    x: -800,
    y: 30,
    alt: 60,
    hdg: Math.PI / 2,
    battery: 82,
    gimbal: -80,
  });
  robot("mu-2", {
    // One of two with a multispectral camera, for plant-health surveys.
    ndvi: true,
    x: PLACES.perimeter[0][0],
    y: PLACES.perimeter[0][1],
    alt: 40,
    hdg: Math.PI,
    battery: 64,
    gimbal: -35,
  });
  robot("mu-3", {
    mode: "ORBIT",
    x: PLACES.ferry.x - 35,
    y: PLACES.ferry.y,
    alt: 40,
    hdg: Math.PI * 0.5,
    battery: 33,
    drain: 0.1,
    gimbal: -40,
  });
  robot("mu-4", {
    x: 300,
    y: -265,
    alt: 35,
    battery: 71,
    gimbal: -38,
  });
  // HAWK-2 is flying mu-5 by hand, searching along the waterfront.
  const shore = PLACES.waterfront;
  robot("mu-5", {
    task: "Search · waterfront (by hand)",
    mode: "MANUAL",
    controller: "HAWK-2",
    x: shore[0][0],
    y: shore[0][1],
    alt: 28,
    hdg: Math.PI * 0.8,
    battery: 55,
    gimbal: -48,
    hand: { path: shore.concat(shore.slice(1, -1).reverse()), idx: 1, alt: 28, loop: true, speed: 6 },
  });
  robot("mu-6", {
    ndvi: true,
    mode: "LANDED",
    x: W.home.x + 8,
    y: W.home.y + 2,
    alt: 0,
    battery: 100,
    gimbal: -10,
  });

  // PTZ cameras: fixed, mains-powered, wired. alt is mount height above the
  // ground at its foot.
  const ptz = (id, o) =>
    robot(id, {
      kind: "ptz",
      mode: "SCAN",
      battery: 100,
      drain: 0,
      gimbal: -15,
      power: "mains",
      ...o,
      scanBase: o.hdg,
    });
  // The Citadel's signal mast, on the parade square (30 m, in the Gazebo model).
  ptz("cam-mast", { task: "Mast camera · Citadel", x: 110.7, y: -52.2, alt: 30, hdg: Math.PI * 0.35, gimbal: -20 });
  // On the end of Cable Wharf (a public wharf), facing the ferry terminal.
  ptz("cam-harbour", { task: "Pole camera · Cable Wharf", x: 805, y: 224, alt: 9, hdg: -1.17 });
  ptz("cam-common", { task: "Pole camera · the Common", x: -520, y: 160, alt: 8, hdg: Math.PI * 1.1 });

  // Spares on the pad, charged, for new tasks.
  // Two of the fleet carry a thermal camera beside the daylight one. Not
  // all of them: it is a dearer, heavier payload, and which aircraft you
  // send is then a decision the operator makes when crewing a search.
  robot("mu-7", { mode: "LANDED", task: "Landed · spare", x: W.home.x - 8, y: W.home.y - 6, alt: 0, battery: 100, gimbal: -10, thermal: true });
  robot("mu-8", { mode: "LANDED", task: "Landed · spare", x: W.home.x + 2, y: W.home.y - 10, alt: 0, battery: 96, gimbal: -10, thermal: true });

  W.robot = (id) => W.robots.find((r) => r.id === id) ?? null;
  W.mobile = (r) => r.kind !== "ptz";

  // ---- Other things in the world ----------------------------------------

  // A convoy driving a loop of downtown streets between the hill and the
  // harbour (mu-4 escorts it, on TK-4); the loop is routed on OSM streets.
  W.cars.push({
    id: "convoy",
    x: C.convoy[0][0],
    y: C.convoy[0][1],
    hdg: 0,
    speed: 8,
    idx: 1,
    path: C.convoy,
  });

  // A point at distance s along a polyline with cumulative lengths `cum`,
  // and the direction there.
  function along(pts, cum, s) {
    let i = 1;
    while (i < pts.length - 1 && cum[i] < s) i++;
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const L = cum[i] - cum[i - 1] || 1;
    const k = clamp((s - cum[i - 1]) / L, 0, 1);
    return { x: ax + (bx - ax) * k, y: ay + (by - ay) * k, ux: (bx - ax) / L, uy: (by - ay) / L };
  }
  function measured(pts) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return { pts, cum, L: cum.at(-1) };
  }

  // Dev: street traffic, the worst case for visual noise. Every car a camera
  // sees becomes its own detection and alert (a city at rush hour):
  // traffic in both directions on every street, and cars parked along the
  // downtown curbs. Off by default; "Dev: traffic flood" in the palette.
  W.traffic = [];
  W.trafficOn = false;
  const inBounds = (x, y) => x > W.bounds.x0 && x < W.bounds.x1 && y > W.bounds.y0 && y < W.bounds.y1;
  function makeTraffic() {
    const T = rng(99);
    const tr = (a, b) => a + (b - a) * T();
    const out = [];
    let n = 0;
    const id = () => `V-${String(++n).padStart(3, "0")}`;
    const streets = W.roads.filter((r) => r.car).map((r) => ({ ...measured(r.pts), w: r.w, cls: r.cls }));
    const total = streets.reduce((s, r) => s + r.L, 0);
    // About 550 moving, both directions, whatever the street network.
    const gap = (total * 2) / 550;
    for (const road of streets) {
      for (const dir of [1, -1]) {
        const lane = { speed: tr(7, 13), seed: tr(0, 100) };
        for (let s = tr(0, gap); s < road.L; s += tr(gap * 0.5, gap * 1.5)) out.push({ id: id(), road, s, dir, off: road.w / 4, lane, moving: true });
      }
      // Parked: both curbs downtown (east of the hill), not near the ends
      // of a way, where the crossings are.
      if (road.cls === "primary" || road.cls === "secondary") continue;
      for (const side of [1, -1]) {
        for (let s = 10; s < road.L - 10; s += 6.5) {
          const p = along(road.pts, road.cum, s);
          if (p.x < 300 || T() < 0.3) continue;
          out.push({ id: id(), road, s, dir: side, off: road.w / 2 - 0.9, moving: false });
        }
      }
    }
    for (const c of out) placeCar(c);
    return out.filter((c) => inBounds(c.x, c.y));
  }
  function placeCar(c) {
    // dir +1 runs along the way with its lane on the right, -1 the other way.
    const p = along(c.road.pts, c.road.cum, c.s);
    c.x = p.x + p.uy * c.dir * c.off;
    c.y = p.y - p.ux * c.dir * c.off;
    c.hdg = Math.atan2(p.ux * c.dir, p.uy * c.dir);
  }
  function stepTraffic(dt) {
    for (const c of W.traffic) {
      if (!c.moving) continue;
      // Stop-and-go, shared by the whole lane so nobody drives through anyone.
      const v = c.lane.speed * clamp(0.35 + 0.9 * Math.sin(W.t * 0.12 + c.lane.seed), 0, 1);
      c.s = (((c.s + c.dir * v * dt) % c.road.L) + c.road.L) % c.road.L;
      placeCar(c);
    }
  }
  W.setTraffic = (on) => {
    W.trafficOn = on;
    W.traffic = on ? makeTraffic() : [];
    if (!on) for (const d of W.detections.filter((x) => x.car)) W.removeMark(d);
    GCS.emit?.("traffic", on);
    return W.traffic.length;
  };
  if (localStorage.getItem("gcs-traffic") === "1") W.setTraffic(true);

  // Robot colours, two schemes to compare (palette: "Dev: robot colours").
  //   "each": a colour per robot, as the mockup began. It tells them apart at
  //           a glance, but the colours collide with status (orange is also
  //           "warning", pink is also "flown by hand") and with what red and
  //           blue mean on a military map.
  //   "one":  every robot the friendly colour; a number tells them apart
  //           (the same number as in the Robots list) and colour is kept for
  //           status alone.
  W.setColorScheme = function (scheme) {
    W.colorScheme = scheme === "each" ? "each" : "one";
    document.body.dataset.robotColours = W.colorScheme;
    // The badge says which robot it is, not where it sits in the list: a
    // drone takes the number in its own name (mu-7 is 7), cameras count in a
    // series of their own, and the colour tells the two apart. A name with no
    // number in it falls back to its place in its own series.
    let drones = 0;
    let cams = 0;
    W.robots.forEach((r) => {
      r.idColor ??= r.color;
      const ptz = r.kind === "ptz";
      ptz ? (cams += 1) : (drones += 1);
      const own = ptz ? null : /(\d+)\s*$/.exec(r.id.split("/").pop());
      r.num = own ? Number(own[1]) : ptz ? cams : drones;
      r.color = W.colorScheme === "one" ? (r.kind === "ptz" ? GCS.colors.camera : GCS.colors.friend) : r.idColor;
    });
  };
  // "one" unless the other was chosen: a browser that forgets the choice
  // shouldn't fall back to the colour-per-robot scheme.
  let savedScheme = null;
  try {
    savedScheme = localStorage.getItem("gcs-robot-colours");
  } catch {}
  W.setColorScheme(savedScheme ?? "one");

  // A two-person ground team, sharing positions over TAK, walking up and
  // down Ahern Avenue on the west side of the hill.
  {
    const ahern = W.roads.filter((r) => r.name === "Ahern Avenue").sort((a, b) => b.pts.length - a.pts.length)[0];
    const walk = measured(ahern ? ahern.pts : [[-250, -190], [-330, 140]]);
    // role: the letter ATAK puts inside a team member's circle (TL team
    // lead, HQ, S sniper, + medic, FO forward observer, R radio operator,
    // K9; a plain team member has none). roleName is for the panels.
    const TEAM = [
      ["VIPER-1", "TL", "Team Lead"],
      ["VIPER-2", "FO", "Forward Observer"],
    ];
    for (const [i, [name, role, roleName]] of TEAM.entries()) {
      W.tak.push({ id: name, role, roleName, walk, s: 40 + i * 6, x: 0, y: 0, hdg: 0, dir: 1, speed: 1.5, color: "#3ee0e0" });
    }
  }
  // A person on foot: along their street if they have one, otherwise the old
  // drift on the spot.
  // Inside a polygon, for the roaming walker below.
  function inPts(pts, x, y) {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  // The nearest point of a polygon's outline, for crossing to it.
  function nearestOnPts(pts, x, y) {
    let best = null;
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      const dx = bx - ax;
      const dy = by - ay;
      const t = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      const qx = ax + dx * t;
      const qy = ay + dy * t;
      const d = Math.hypot(qx - x, qy - y);
      if (!best || d < best.d) best = { x: qx, y: qy, d };
    }
    return best;
  }

  // Wanders a park and now and then crosses the road to the next one.
  // Deliberately not a route: the point of her is that she does not go
  // anywhere you could have predicted, and that where you last saw her is
  // not where she is. She walks to a spot, picks another, and every few
  // minutes the spot is in the other park, which means crossing the road.
  //
  // The first version steered by a drifting heading and turned back at the
  // railings, and spent forty minutes inside seventy-five metres, bouncing
  // on the boundary between the two parks. Walking to somewhere is what
  // makes it look like a child and covers the ground.
  function roamGoal(p, pts, inset) {
    const m = p.roam;
    const xs = pts.map((q) => q[0]);
    const ys = pts.map((q) => q[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    for (let i = 0; i < 60; i++) {
      m.seed = (m.seed * 1103515245 + 12345) & 0x7fffffff;
      const u = (m.seed / 0x7fffffff) * (Math.max(...xs) - Math.min(...xs)) + Math.min(...xs);
      m.seed = (m.seed * 1103515245 + 12345) & 0x7fffffff;
      const v = (m.seed / 0x7fffffff) * (Math.max(...ys) - Math.min(...ys)) + Math.min(...ys);
      // Pulled a little toward the middle so she is not forever on the edge.
      const x = u + (cx - u) * inset;
      const y = v + (cy - v) * inset;
      if (inPts(pts, x, y)) return { x, y };
    }
    return { x: cx, y: cy };
  }

  function stepRoam(p, dt) {
    const m = p.roam;
    m.seed = m.seed ?? 20261216;
    const here = m.parks[m.at];
    if (!m.goal) m.goal = roamGoal(p, here, 0.25);

    const dx = m.goal.x - p.x;
    const dy = m.goal.y - p.y;
    const d = Math.hypot(dx, dy) || 1;
    p.hdg = Math.atan2(dx, dy);
    const pace = m.crossing ? m.pace * 1.5 : m.pace;
    p.x += (dx / d) * pace * dt;
    p.y += (dy / d) * pace * dt;

    if (d > 4) return;
    // Arrived. Either she is now in the other park, or it is time to go
    // there, or she picks somewhere else in this one.
    if (m.crossing) {
      m.at = 1 - m.at;
      m.crossing = false;
      m.next = W.t + 240 + (m.seed % 180);
      m.goal = roamGoal(p, m.parks[m.at], 0.3);
      return;
    }
    if (W.t > m.next) {
      m.crossing = true;
      m.goal = roamGoal(p, m.parks[1 - m.at], 0.35);
      return;
    }
    m.goal = roamGoal(p, here, 0.2);
  }

  function stepWalker(p, dt) {
    // Somebody (or an animal) keeping with another: a pace or two behind,
    // going where they go.
    if (p.with) {
      const L = W.people.find((q) => q.id === p.with);
      if (L) {
        const gap = p.gap ?? 1.6;
        const tx = L.x - Math.sin(L.hdg) * gap + Math.cos(L.hdg) * (p.side ?? 0.6);
        const ty = L.y - Math.cos(L.hdg) * gap - Math.sin(L.hdg) * (p.side ?? 0.6);
        const d = Math.hypot(tx - p.x, ty - p.y);
        const go = Math.min(d, 2.2 * dt);
        if (d > 0.05) {
          p.x += ((tx - p.x) / d) * go;
          p.y += ((ty - p.y) / d) * go;
        }
        p.hdg = L.hdg;
        return;
      }
    }
    if (p.roam) return stepRoam(p, dt);
    if (!p.walk) {
      p.hdg += Math.sin(W.t * 0.3 + p.x) * 0.5 * dt;
      p.x += Math.sin(p.hdg) * p.wander * dt;
      p.y += Math.cos(p.hdg) * p.wander * dt;
      // Someone a scenario has put in one place stays in it: they turn back
      // at the edge rather than drifting out of the area being searched.
      const b = p.keepIn;
      if (b) {
        if (p.x < b.x0 || p.x > b.x1 || p.y < b.y0 || p.y > b.y1) {
          p.x = clamp(p.x, b.x0, b.x1);
          p.y = clamp(p.y, b.y0, b.y1);
          p.hdg += Math.PI * 0.6;
        }
      }
      return;
    }
    const w = p.walk;
    p.s += p.dir * p.speed * dt;
    if (p.s > w.L - 5 || p.s < 5) p.dir *= -1;
    const q = along(w.pts, w.cum, p.s);
    const off = p.side ?? 5.6;
    p.x = q.x + q.uy * off;
    p.y = q.y - q.ux * off;
    p.hdg = Math.atan2(q.ux * p.dir, q.uy * p.dir);
  }

  function stepTak(p, dt) {
    const w = p.walk;
    p.s += p.dir * p.speed * dt;
    if (p.s > w.L - 5 || p.s < 5) p.dir *= -1;
    const q = along(w.pts, w.cum, p.s);
    // One of the team loses GPS for half a minute every few: downtown,
    // between tall buildings, it happens. What TAK has for them then is
    // where they last were, and the map should say so rather than draw an
    // old position as if it were now. (ATAK strikes the circle through.)
    const lost = p.flaky && W.t % 150 > 110;
    if (lost && p.fixAt != null) return;
    p.fixAt = W.t;
    // On the sidewalk, right of the way.
    p.x = q.x + q.uy * 5;
    p.y = q.y - q.ux * 5;
    p.hdg = Math.atan2(q.ux * p.dir, q.uy * p.dir);
  }
  W.takAge = (p) => (p.fixAt == null ? 0 : W.t - p.fixAt);
  for (const p of W.tak) stepTak(p, 0);
  if (W.tak.length) W.tak[W.tak.length - 1].flaky = true;

  // Things a robot can be told to follow: vehicles, TAK contacts, people
  // the cameras have detected, and other drones.
  W.trackables = () => [
    ...W.cars.map((c) => ({ ref: c.id, kind: "Vehicle", name: c.id === "convoy" ? "Convoy" : c.id, obj: c })),
    ...W.tak.map((t) => ({ ref: t.id, kind: "TAK contact", name: t.id, obj: t })),
    ...W.detections.map((d) => ({ ref: d.id, kind: "Detection", name: `${d.kind} ${d.id}`, obj: d })),
    ...W.robots.filter((r) => r.kind === "mu").map((r) => ({ ref: r.id, kind: "Robot", name: r.name, obj: r })),
  ];
  // How far a subject could have got since anyone last saw them. 0 while the
  // track is live, so a second behind a tree doesn't start a search.
  // An uncovered task with a relief on the way: how close it is, 0 to 1.
  // null when the task is covered or nobody is coming, which are the other
  // two states the badge has to say apart. A swap between drones used to
  // read exactly like nobody assigned at all.
  W.coverProgress = function (a) {
    if (!a || a.covered || a.paused || a.done) return null;
    const r = a.robots.map(W.robot).find((x) => x && x.role === "relief");
    if (!r) return null;
    const o = a.kind === "follow" && W.trackable(a.geom.ref);
    const p = a.kind === "survey" && r.target ? { x: r.target.x, y: r.target.y } : o ? followSpot(o, r) : nearestOn(a, r.x, r.y);
    const d = Math.hypot(p.x - r.x, p.y - r.y);
    const from = Math.max(r.reliefFrom ?? d, d, 40);
    return clamp(1 - (d - 25) / Math.max(from - 25, 1), 0, 1);
  };

  W.lostRadius = function (o) {
    if (!o || !W.isDetection(o)) return 0;
    const age = W.t - o.t;
    if (age < W.LOST_AFTER) return 0;
    // From zero at the moment they count as lost, rather than jumping to
    // whatever the age happened to be.
    const spread = Math.max(W.LOST_MIN_SPEED, (o.v ?? 1) * 1.3);
    return Math.min((age - W.LOST_AFTER) * spread, W.LOST_MAX);
  };
  W.trackable = (ref) => W.trackables().find((t) => t.ref === ref)?.obj ?? null;
  W.trackableName = (ref) => W.trackables().find((t) => t.ref === ref)?.name ?? ref;
  W.trackableNear = (x, y, within = 60) =>
    W.trackables()
      .map((t) => ({ ...t, d: Math.hypot(t.obj.x - x, t.obj.y - y) }))
      .filter((t) => t.d < within)
      .sort((p, q) => p.d - q.d)[0] ?? null;
  // Where a follower sits: behind and a little to the side.
  // Following holds a spot off the subject's shoulder, which gives you one
  // side of them for as long as you watch. Circling walks that spot around
  // them instead, at about 6 m/s, so the camera gets every side and the
  // aircraft isn't parked in the same piece of sky.
  const CIRCLE_R = 30;
  function followSpot(o, r = null) {
    if (r?.circle) {
      // Aim at a point on the circle a little ahead of where the drone
      // already stands, the way the fixed-point orbit does, so it rides the
      // circle instead of cutting across the subject.
      const ang = Math.atan2(r.x - o.x, r.y - o.y) + 0.6;
      return { x: o.x + Math.sin(ang) * CIRCLE_R, y: o.y + Math.cos(ang) * CIRCLE_R };
    }
    const h = o.hdg ?? 0;
    return { x: o.x - Math.sin(h) * 30 + Math.cos(h) * 8, y: o.y - Math.cos(h) * 30 - Math.sin(h) * 8 };
  }
  W.followSpot = followSpot;

  // People who aren't on TAK, for the robots to find: one on the
  // waterfront boardwalk (mu-5's search), one on the Common (the survey),
  // one on the glacis (the perimeter patrol).
  // What a detector's second stage would describe about each of them:
  // top colour (clothes), bottom colour (legs), a backpack, a hat. These
  // are the attributes a search can ask for.
  W.people.push({ id: "p1", x: 800, y: -60, hdg: 0, wander: 0.6, clothes: [180, 60, 50], legs: [38, 38, 44] });
  W.people.push({ id: "p2", x: -610, y: 190, hdg: 1, wander: 0.4, clothes: [60, 70, 160], legs: [38, 38, 44], pack: true });
  W.people.push({ id: "p3", x: 60, y: 150, hdg: 2, wander: 0.5, clothes: [200, 180, 60], legs: [60, 70, 160], hat: true });

  // A child in the wooded parks, in the world from the start rather than
  // put there by a scenario: she wanders Camp Hill or the Public Gardens,
  // and every few minutes crosses the road between them to the other one. Somebody small
  // and slow who does not stay where you last saw her is what a search is
  // actually for, and the mockup should have one without anybody having to
  // arrange it.
  {
    const park = (name) => GCS.citadel.ground.find((g) => g.name === name)?.pts.map((q) => [q[0], q[1]]) ?? null;
    // The two wooded parks, not the open Commons: the place where a camera
    // has trouble is the place that needs somebody in it. On the Commons
    // she was found on the first pass every time, and the woods were empty.
    const a = park("Public Gardens");
    const b = park("Camp Hill Cemetery");
    if (a && b) {
      const mid = (pts) => {
        const xs = pts.map((q) => q[0]);
        const ys = pts.map((q) => q[1]);
        return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
      };
      const home = mid(b);
      // A dog off the lead in the same park. The classic thing a camera
      // finds when it is looking for a child, so the mockup should have
      // one: it is the case the search has to get right.
      W.people.push({
        id: "dog",
        x: home.x + 40,
        y: home.y - 30,
        hdg: 2.4,
        dog: true,
        clothes: [120, 96, 60],
        roam: { parks: [b, a], at: 0, pace: 1.4, goal: null, crossing: false, next: 320, seed: 77041 },
      });
      W.people.push({
        id: "child",
        x: home.x,
        y: home.y,
        hdg: 1.1,
        child: true,
        clothes: [214, 69, 54],
        legs: [60, 70, 160],
        pack: true,
        // The picture on the missing-child notice, and on the front of her
        // head: a flat face you can only see from in front of her.
        face: "portraits/missing-child.png",
        roam: { parks: [b, a], at: 0, pace: 0.55, goal: null, crossing: false, next: 200, seed: 20261216 },
      });
      // And the people a search has to tell her apart from: three adults
      // out in the same two parks, dressed differently from her and from
      // each other. Without them "a child in a red top" and "anyone" find
      // the same one person and the difference never shows.
      const walkers = [
        ["walker-1", -70, 40, { clothes: [60, 70, 160], legs: [38, 38, 44] }, 1.25, 51],
        ["walker-2", 60, -50, { clothes: [200, 180, 60], legs: [70, 130, 70], hat: true }, 1.1, 52],
        ["walker-3", 20, 70, { clothes: [214, 69, 54], legs: [38, 38, 44], pack: true }, 1.3, 53],
      ];
      // And another child, also in a red top. The simulator's people are
      // much alike from the air, and with only one child in the park "a
      // child in red" could not be wrong. This one makes it possible to
      // pick the wrong one, which is what the face on the report is for:
      // different hair, no backpack, dark trousers, a different face.
      W.people.push({
        id: "child-2",
        x: home.x - 30,
        y: home.y + 55,
        hdg: 0.4,
        child: true,
        clothes: [214, 69, 54],
        legs: [38, 38, 44],
        face: "portraits/other-child.png",
        roam: { parks: [b, a], at: 0, pace: 0.6, goal: null, crossing: false, next: 260, seed: 4711 },
      });
      for (const [id, dx, dy, wear, pace, seed] of walkers) {
        W.people.push({ id, x: home.x + dx, y: home.y + dy, hdg: seed, ...wear, roam: { parks: seed % 2 ? [b, a] : [a, b], at: 0, pace, goal: null, crossing: false, next: 150 + seed * 3, seed: 7000 + seed } });
      }
    }
  }

  // They walk a street each rather than drifting on the spot: a follow task
  // has nothing to follow if nobody goes anywhere, and a camera never gets a
  // second look at someone who never moves. Each takes the road nearest
  // where they stood and turns round at the ends, the way the TAK team do.
  {
    // Long enough to be a walk rather than a pace: a 40 m stretch of street
    // would leave someone shuffling on the spot, which is what this fixes.
    const streets = W.roads
      .filter((r) => r.pts && r.pts.length > 3)
      .map((r) => ({ r, w: measured(r.pts) }))
      .filter(({ w }) => w.L > 150);
    const PACE = { p1: 1.3, p2: 1.1, p3: 1.5 };
    for (const p of W.people) {
      let best = null;
      for (const { r, w } of streets)
        for (const [i, q] of r.pts.entries()) {
          const d = Math.hypot(q[0] - p.x, q[1] - p.y);
          if (!best || d < best.d) best = { d, r, w, i };
        }
      if (!best) continue;
      p.walk = best.w;
      // On the pavement, not down the middle of the road: half the street's
      // width plus a stride, on one side, which is the side they keep.
      p.side = (best.r.w ?? 8) / 2 + 1.6;
      p.s = Math.min(Math.max(p.walk.cum[best.i] ?? 0, 5), p.walk.L - 5);
      p.dir = 1;
      p.speed = PACE[p.id] ?? 1.2;
      p.street = best.r.name ?? null;
    }
    for (const p of W.people) stepWalker(p, 0);
  }

  // ---- Alerts -----------------------------------------------------------

  let alertSeq = 0;
  // One alert per owner per key until the key is cleared (hysteresis). The
  // owner is a robot or a task.
  // Is the problem behind an alert still going on? Its owner's flag clears
  // when the trouble does (battery back up, link back); the alert itself
  // stays in the list until it's acknowledged.
  W.alertActive = function (a) {
    const owner = a.robot ? W.robot(a.robot) : a.area ? W.area(a.area) : null;
    return !!owner?.flags?.[a.key];
  };
  // What each owner last raised, by key, so the re-alert gap can be enforced.
  const lastAlert = new Map();

  // ---- Alert thresholds ----------------------------------------------
  //
  // These were constants written into the alert code. They shouldn't be:
  // what counts as worth saying depends on the job. A convoy escort flying
  // between buildings drops the mesh for ten seconds a lap and the operator
  // does not want to hear about it; a survey at the edge of the mesh expects
  // long outages but wants the battery earlier, because it is further from
  // home. Same aircraft, same software, different thresholds.
  //
  // Measured over an hour of this sim: dropouts run a median of 11 s and
  // never last past 16 s, which is why "Standard" holds the no-route alert
  // for 10 s. An alert the operator cannot act on before it heals itself
  // teaches them to ignore the ones they can.
  W.ALERT_PROFILES = [
    {
      id: "standard",
      name: "Standard",
      desc: "Mixed work over a town, drones within a few hundred metres of a gateway",
      rules: { batWarn: 25, batCrit: 15, batClear: 40, linkWarn: 45, linkClear: 55, noRouteHold: 10, noRouteCrit: 30, realert: 120 },
    },
    {
      id: "close",
      name: "Close watch",
      desc: "A fixed site with gateways in sight: anything unusual is worth hearing at once",
      rules: { batWarn: 30, batCrit: 18, batClear: 45, linkWarn: 55, linkClear: 65, noRouteHold: 3, noRouteCrit: 15, realert: 60 },
    },
    {
      id: "range",
      name: "Long range",
      desc: "Working at the edge of the mesh: outages are expected, the flight home is not free",
      rules: { batWarn: 35, batCrit: 20, batClear: 50, linkWarn: 30, linkClear: 42, noRouteHold: 45, noRouteCrit: 120, realert: 300 },
    },
  ];
  W.alertProfile = "standard";
  W.alertRules = { ...W.ALERT_PROFILES[0].rules };
  W.setAlertProfile = function (id) {
    const p = W.ALERT_PROFILES.find((x) => x.id === id);
    if (!p) return null;
    W.alertProfile = p.id;
    W.alertRules = { ...p.rules };
    // The flags carry the old thresholds' hysteresis; clearing them lets the
    // new ones decide from the state the robots are actually in.
    for (const r of W.robots) r.flags.bat25 = r.flags.bat15 = r.flags.link = r.flags.nolink = false;
    lastAlert.clear();
    return p;
  };

  // How long before the same owner can raise the same kind of alert again.
  // The flags above stop an alert repeating while the problem lasts, but a
  // problem that comes and goes (a link crossing its threshold as the drone
  // passes behind a building) clears the flag and raises again, and a few
  // minutes of that buries everything else in the list. Measured over twenty
  // simulated minutes, link and route alerts were 43 of the 55 raised.
  // (W.alertRules.realert holds the gap; the profiles above set it.)
  W.alert = function (owner, level, key, text, where) {
    if (owner && owner.flags[key]) return null;
    if (owner) owner.flags[key] = true;
    const since = owner && lastAlert.get(`${owner.id}|${key}`);
    if (since != null && W.t - since < W.alertRules.realert) {
      // Still flapping: say so on the row that is already there rather than
      // adding another. An acknowledged one is left alone, so a genuine
      // recurrence after the gap still arrives as its own alert.
      const open = W.alerts.find((a) => !a.acked && a.key === key && (a.robot ?? a.area) === owner.id);
      if (open) {
        open.repeats = (open.repeats ?? 1) + 1;
        open.text = text;
        open.t = W.t;
        if (where) open.where = where;
      }
      return null;
    }
    if (owner) lastAlert.set(`${owner.id}|${key}`, W.t);
    const isRobot = owner && W.robots.includes(owner);
    const a = {
      id: ++alertSeq,
      robot: isRobot ? owner.id : null,
      area: owner && !isRobot ? owner.id : null,
      level,
      // What raised it: the owner's flag of this name stays set for as long
      // as the problem lasts (see W.alertActive).
      key,
      text,
      t: W.t,
      acked: false,
      where: where ?? (owner ? anchor(owner) : null),
    };
    W.alerts.unshift(a);
    GCS.emit("alert", a);
    return a;
  };
  const anchor = (o) => (o.geom ? W.areaAnchor(o) : { x: o.x, y: o.y });

  // ---- Tasks -----------------------------------------------------
  //
  // A persistent action on a place, backed by a group of robots:
  //   watch   a point, kept under continuous observation
  //   patrol  a line, flown back and forth
  //   survey  an area, covered once in lanes (finishes)
  //   follow  a moving object (the convoy, a TAK team), kept in view
  // In the UI these are all just "tasks": ongoing commands with robots.
  // Drones take turns: one on station, the rest ready or charging; before the
  // one on station runs low, the best-charged spare flies out to relieve it,
  // and it goes home to charge once relieved. PTZ cameras in the group point
  // at it whenever it's in their range.
  //
  // `keep`: "until removed" stays after finishing; "until done" removes itself.

  let areaSeq = 0;
  const KIND_NAME = { watch: "Point watch", patrol: "Line patrol", survey: "Area survey", follow: "Follow" };

  // Tasks run on a task server, not in the GCS, and come in licensed
  // packages: "tactical" gives watch, patrol and follow; "gis" gives survey
  // (and later WebODM mapping). Each task is a live SpiriSynq object that the
  // task server owns, at tasks/<id>, of type <package>/<task>; the GCS holds
  // a mirror and asks the server for changes (js/taskdata.js). Mocked here:
  // changes apply at once.
  W.packages = {
    tactical: { name: "Tactical", tasks: ["watch", "patrol", "follow"], installed: true },
    gis: { name: "GIS", tasks: ["survey"], installed: true },
  };
  W.packageOf = (kind) => Object.keys(W.packages).find((p) => W.packages[p].tasks.includes(kind)) ?? null;
  W.typeOf = (kind) => `${W.packageOf(kind)}/${kind}`;
  // true, or why the task server can't run this kind of task.
  W.taskInstalled = (kind) => {
    const p = W.packages[W.packageOf(kind)];
    return p?.installed ? true : `${KIND_NAME[kind] ?? kind} needs the ${p?.name ?? "?"} task package`;
  };
  // Uninstalling a package leaves its tasks on the server with nothing to
  // run them: their robots hold until it's back.
  W.setPackage = function (id, on) {
    const p = W.packages[id];
    p.installed = on;
    for (const a of W.areas) {
      if (!p.tasks.includes(a.kind)) continue;
      a.noRunner = !on;
      if (!on && !a.paused) (W.pauseArea(a), (a.pausedByPackage = true));
      if (on && a.pausedByPackage) (W.resumeArea(a), (a.pausedByPackage = false));
    }
    GCS.emit("areas");
  };

  W.addArea = function ({ kind, geom, robots, keep, name, crew, searching, wanted, product, outward }) {
    const a = {
      id: `TK-${++areaSeq}`,
      kind,
      name: name ?? KIND_NAME[kind],
      geom,
      robots: [],
      keep: keep ?? (kind === "survey" ? "until done" : "until removed"),
      relieveAt: 30,
      alt: kind === "survey" ? 60 : kind === "follow" ? 35 : 40,
      created: W.t,
      // How many this task wants: while it is looking, and once it has
      // found what it was looking for.
      crew: null,
      flags: {},
      status: "",
      done: false,
      progress: 0,
    };
    if (crew) a.crew = { find: crew.find ?? robots.length, hold: crew.hold ?? 1 };
    // Who it is looking for: any of a child, an adult, an animal. A search
    // for a child does not put every adult it sees in front of the
    // operator, and says how many it passed over. None of them means it is
    // not a search at all, only a map.
    const look = Array.isArray(searching)
      ? W.LOOK_KINDS.filter((k) => searching.includes(k))
      : searching === true || searching === "anyone"
        ? ["child", "adult"]
        : W.LOOK_KINDS.includes(searching)
          ? [searching]
          : [];
    a.searching = look.length > 0;
    a.looking = look.length ? look : null;
    // What they are wearing or carrying, for a search for a person. Each
    // is optional: an empty list of colours means any colour.
    const any = wanted && (wanted.top?.length || wanted.bottom?.length || wanted.pack || wanted.hat);
    a.wanted = a.searching && any && (look.includes("child") || look.includes("adult")) ? { top: wanted.top ?? [], bottom: wanted.bottom ?? [], pack: !!wanted.pack, hat: !!wanted.hat } : null;
    a.passed = 0;
    if (kind === "survey") a.lanes = orderedLanes(geom.pts, 40);
    // A search that grows outward from a point has no area to cut into
    // lanes: it has rings, and a wedge of them for each aircraft.
    if (kind === "survey" && outward) {
      a.outward = { x: outward.x, y: outward.y, dir: outward.dir ?? null, R: outward.R ?? OUT_R };
      a.keep = "until removed";
      planOutward(a, Math.max(1, Math.min(robots.filter((r) => r.kind !== "ptz").length || 1, crew?.find ?? 99)));
    }
    // A survey can also be asked for a plant-health map. It needs an
    // aircraft with the multispectral camera on it; the others still fly
    // their blocks and read nothing.
    if (kind === "survey" && product === "health") {
      a.product = "health";
      const xs = geom.pts.map((q) => q[0]);
      const ys = geom.pts.map((q) => q[1]);
      const S = W.HEALTH_CELL;
      a.healthCells = 0;
      for (let x = Math.floor(Math.min(...xs) / S) * S + S / 2; x < Math.max(...xs); x += S) for (let y = Math.floor(Math.min(...ys) / S) * S + S / 2; y < Math.max(...ys); y += S) if (W.inArea(a, x, y)) a.healthCells++;
    }
    W.areas.push(a);
    for (const r of robots) W.assign(r, a);
    a.made = true;
    GCS.emit("areas");
    return a;
  };

  W.area = (id) => W.areas.find((a) => a.id === id) ?? null;

  // Is a point inside a task's shape? Areas only; anything else is false.
  W.inArea = function (a, x, y) {
    const pts = a?.geom?.type === "area" ? a.geom.pts : null;
    if (!pts) return false;
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };

  // A survey that is looking for somebody rather than mapping: it asks the
  // operator about the people it finds. Mapping surveys stay quiet, which
  // is why this is a flag and not a rule about surveys.
  W.searchAreaAt = (x, y) => W.areas.find((a) => a.searching && !a.done && W.inArea(a, x, y)) ?? null;

  // Could this be who the task is looking for? Unknown counts as yes: the
  // detector not being able to tell is a reason to ask a person, not a
  // reason to skip them.
  W.matchesLooking = function (a, d) {
    const want = a?.looking;
    if (!want) return true;
    const L = d?.looks ?? {};
    // Sure is the operative word throughout: a dog seen through branches
    // is not yet known to be a dog, and still gets put in front of a
    // person on a search for a child.
    if (L.animal === true) return want.includes("animal");
    if (L.child != null && !want.includes(L.child ? "child" : "adult")) return false;
    // Known to be a person, age not made out.
    if (L.child == null && L.animal === false && !want.includes("child") && !want.includes("adult")) return false;
    // Then what they are wearing and carrying, the same way: only what the
    // camera has actually made out can rule somebody out. A top it has not
    // seen the colour of is not a top of the wrong colour.
    const w = a.wanted;
    if (w && L.animal !== true) {
      const top = W.clothesName(L.clothes);
      const bottom = W.clothesName(L.bottom);
      if (w.top?.length && top && !w.top.includes(top)) return false;
      if (w.bottom?.length && bottom && !w.bottom.includes(bottom)) return false;
      if (w.pack && L.pack === false) return false;
      if (w.hat && L.hat === false) return false;
    }
    return true;
  };
  W.LOOK_KINDS = ["child", "adult", "animal"];
  const LOOK_WORD = { child: "a child", adult: "an adult", animal: "an animal" };
  // "a child", "a child or an animal", "a child, an adult or an animal".
  W.lookingName = function (a) {
    const w = (a?.looking ?? []).map((k) => LOOK_WORD[k]);
    const who = w.length > 1 ? `${w.slice(0, -1).join(", ")} or ${w[w.length - 1]}` : (w[0] ?? "");
    const x = a?.wanted;
    if (!x) return who;
    const bits = [];
    if (x.top?.length) bits.push(`${x.top.join(" or ")} top`);
    if (x.bottom?.length) bits.push(`${x.bottom.join(" or ")} bottoms`);
    if (x.pack) bits.push("backpack");
    if (x.hat) bits.push("hat");
    return bits.length ? `${who}, ${bits.join(", ")}` : who;
  };
  const COLOUR_NAMES = [
    [[214, 69, 54], "red"],
    [[180, 60, 50], "red"],
    [[60, 70, 160], "blue"],
    [[200, 180, 60], "yellow"],
    [[70, 130, 70], "green"],
    [[225, 225, 220], "white"],
    [[38, 38, 44], "dark"],
  ];
  // The colours a search can ask for, and the swatch each is shown with.
  W.COLOURS = { red: "#d64536", blue: "#3c46a0", yellow: "#c8b43c", green: "#468246", white: "#e1e1dc", dark: "#26262c" };
  W.clothesName = function (c) {
    if (!c) return null;
    let best = null;
    for (const [rgb, name] of COLOUR_NAMES) {
      const d = Math.hypot(rgb[0] - c[0], rgb[1] - c[1], rgb[2] - c[2]);
      if (!best || d < best.d) best = { d, name };
    }
    return best.name;
  };
  // How the detector would describe what it has.
  W.describeLooks = function (d) {
    if (d?.looks?.animal === true) return d.looks.size ? `a ${d.looks.size} animal` : "an animal";
    const L = d?.looks ?? {};
    const bits = [];
    if (L.child != null) bits.push(L.child ? "a child" : "an adult");
    else if (L.clothes || L.bottom) bits.push("a person");
    const top = W.clothesName(L.clothes);
    const bottom = W.clothesName(L.bottom);
    const wear = [top && `a ${top} top`, bottom && `${bottom} bottoms`].filter(Boolean);
    if (wear.length) bits.push(`in ${wear.join(" and ")}`);
    const has = [L.pack && "a backpack", L.hat && "a hat"].filter(Boolean);
    if (has.length) bits.push(`with ${has.join(" and ")}`);
    if (bits.length) return bits.join(" ");
    return d?.thermal ? "something warm, not enough in view to say what" : "height and colour not clear yet";
  };

  W.assign = function (r, a) {
    if (r.area === a.id) return;
    // What it was on before this. A search borrows the fleet; when the
    // thing is found the ones that are no longer needed should go back to
    // the job they were taken off, not sit in the sky waiting to be told.
    if (r.area && r.area !== a.id) r.prevArea = r.area;
    if (r.area) W.unassign(r, true);
    r.area = a.id;
    r.role = r.kind === "ptz" ? "camera" : r.alt > 0.2 ? "ready" : "charging";
    r.look = null;
    a.robots.push(r.id);
    // Given to a search by hand after it was set up: the operator wants it
    // out there, whatever number the search was started with. Without this
    // a look sent with one aircraft kept every later one on the pad as a
    // spare.
    if (a.crew && a.made && r.kind !== "ptz") a.crew.find = Math.max(a.crew.find, a.robots.map(W.robot).filter((o) => o && o.kind !== "ptz").length);
    GCS.emit("areas");
  };

  // Put a robot back on whatever it was doing before, if that still exists
  // and nothing else has claimed it since. Otherwise it is simply released.
  W.releaseTo = function (r) {
    const back = r.prevArea && W.area(r.prevArea);
    r.prevArea = null;
    if (back && !back.done) {
      W.assign(r, back);
      r.prevArea = null;
      return back;
    }
    W.unassign(r);
    return null;
  };

  // A task that has done what it was for, keeping the few still needed.
  // Who stays: whoever is actually on the thing (on station, or holding a
  // subject), then the best batteries.
  W.standDown = function (a, keep = 0) {
    if (!a) return [];
    const crew = a.robots.map(W.robot).filter(Boolean);
    const rank = (r) => (r.role === "station" ? 0 : r.role === "relief" ? 1 : 2);
    const stay = new Set(
      [...crew]
        .sort((p, q) => rank(p) - rank(q) || q.battery - p.battery)
        .slice(0, keep)
        .map((r) => r.id),
    );
    const sent = [];
    for (const r of crew) {
      if (stay.has(r.id)) continue;
      const back = W.releaseTo(r);
      sent.push({ robot: r.id, to: back?.id ?? null });
    }
    return sent;
  };

  W.unassign = function (r, quiet) {
    const a = W.area(r.area);
    if (a) a.robots = a.robots.filter((id) => id !== r.id);
    r.area = null;
    r.role = null;
    r.look = null;
    if (r.kind === "ptz") {
      r.mode = "SCAN";
    } else if (!quiet && r.controller == null && r.alt > 0.2) {
      // Nothing to do means go home and charge, not hover over the town
      // burning the battery you will want for the next task. A robot moved
      // straight onto another task is unassigned quietly, because that task
      // is about to tell it where to go.
      r.mode = "RTL";
      r.task = `Released · ${homeward(r)}`;
    }
    GCS.emit("areas");
  };

  W.removeArea = function (a) {
    for (const id of [...a.robots]) W.unassign(W.robot(id));
    W.areas = W.areas.filter((x) => x !== a);
    GCS.emit("areas");
  };

  // Change a task's shape (moved point, edited line or polygon, new target).
  // Robots on it pick up the new shape where they are.
  W.reshapeArea = function (a, geom) {
    a.geom = geom;
    // An outward search whose outline is pulled about becomes an ordinary
    // area with lanes: the operator has said where its edge is.
    a.outward = null;
    if (a.kind === "survey") {
      a.lanes = orderedLanes(geom.pts, 40);
      a.laneIdx = 0;
      a.seats = null;
      a.progress = 0;
      a.done = false;
    }
    W.redispatch(a);
  };
  // A new height: robots out on it climb or descend where they are.
  W.setAreaAlt = function (a, alt) {
    a.alt = alt;
    for (const id of a.robots) {
      const r = W.robot(id);
      if (r.controller || r.area !== a.id) continue;
      if (r.orbit) r.orbit.alt = alt;
      if (r.route) r.route.alt = alt;
      if (r.target?.label === a.id) r.target.alt = alt;
      if (r.track) r.trackAlt = alt;
    }
  };
  // Send the robot on station out again, to pick up a changed shape.
  W.redispatch = function (a) {
    for (const id of a.robots) {
      const r = W.robot(id);
      if (r.controller) continue;
      if (r.role === "station") dispatch(r, a, "relief");
    }
    GCS.emit("areas");
  };

  // Paused: robots hold where they are, nobody rotates, no coverage alerts.
  W.pauseArea = function (a) {
    a.paused = true;
    for (const id of a.robots) {
      const r = W.robot(id);
      if (r.kind !== "mu" || r.controller || r.alt < 0.2) continue;
      if (r.role === "station" || r.role === "relief") {
        r.mode = "LOITER";
        r.hold = { x: r.x, y: r.y, alt: r.alt };
        r.task = `${a.id} · paused`;
      }
    }
    GCS.emit("areas");
  };
  W.resumeArea = function (a) {
    a.paused = false;
    a.created = W.t;
    for (const id of a.robots) {
      const r = W.robot(id);
      if (r.kind === "mu" && !r.controller && (r.role === "station" || r.role === "relief")) dispatch(r, a, "relief");
    }
    GCS.emit("areas");
  };

  // Points on the map: markers we published (to TAK) and detections.
  let markSeq = 0;
  // Ground sensors: fixed things that report a trip and nothing else.
  // Empty unless a scenario lays some out; they are not robots (nothing
  // to command) and not markers (nobody put them there by hand).
  W.sensors = [];
  W.addMarker = function (x, y, by, label) {
    const id = `MK-${++markSeq}`;
    const m = { id, x, y, label: label ?? id, by, t: W.t };
    W.markers.push(m);
    return m;
  };
  W.mark = (id) => W.markers.find((m) => m.id === id) ?? W.detections.find((d) => d.id === id) ?? null;
  W.isDetection = (m) => !!m && m.subject !== undefined;
  W.removeMark = function (m) {
    W.markers = W.markers.filter((x) => x !== m);
    if (W.isDetection(m)) {
      W.detections = W.detections.filter((x) => x !== m);
      // Don't immediately re-detect what was dismissed.
      dismissed.set(m.subject, W.t);
      detOf.delete(m.subject);
    }
    // A task following it becomes a watch on where it was last seen.
    for (const a of W.areas) {
      if (a.geom.type !== "object" || a.geom.ref !== m.id) continue;
      a.kind = "watch";
      a.name = `Watch · last seen ${m.id}`;
      W.reshapeArea(a, { type: "point", x: m.x, y: m.y });
    }
  };
  const dismissed = new Map();

  W.areaAnchor = function (a) {
    const g = a.geom;
    if (g.type === "point") return { x: g.x, y: g.y };
    if (g.type === "object") {
      const o = W.trackable(g.ref);
      return o ? { x: o.x, y: o.y } : { x: 0, y: 0 };
    }
    if (g.type === "line") return { x: g.pts[0][0], y: g.pts[0][1] };
    const n = g.pts.length;
    return { x: g.pts.reduce((s, p) => s + p[0], 0) / n, y: g.pts.reduce((s, p) => s + p[1], 0) / n };
  };

  // Nearest point of a task's geometry to (x, y).
  function nearestOn(a, x, y) {
    const g = a.geom;
    if (g.type === "point") return { x: g.x, y: g.y };
    if (g.type === "object") return W.areaAnchor(a);
    const pts = g.type === "area" || g.closed ? g.pts.concat([g.pts[0]]) : g.pts;
    let best = null;
    let bd = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      const dx = bx - ax;
      const dy = by - ay;
      const t = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      const p = { x: ax + dx * t, y: ay + dy * t };
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    return best;
  }
  W.nearestOn = nearestOn;

  // Lawnmower lanes across a polygon, west-east, `step` metres apart.
  // Where a west-east line at height y crosses a shape: its x values.
  function rowCuts(pts, y) {
    const xs = [];
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      if ((ay <= y && by > y) || (by <= y && ay > y)) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
    }
    return xs;
  }
  function lanes(pts, step) {
    const ys = pts.map((p) => p[1]);
    const out = [];
    let flip = false;
    for (let y = Math.min(...ys) + step / 2; y < Math.max(...ys); y += step) {
      const xs = rowCuts(pts, y);
      if (xs.length < 2) continue;
      // A lane stops at a keep-out area and picks up on the far side; the
      // flying between the two pieces goes round it like any other flying.
      // In and out of the shape as often as the row crosses its edge, so
      // a shape with a bay in it, or painted in two lobes, is flown where
      // it is and not straight across the gap. (It was one run from the
      // leftmost crossing to the rightmost.)
      xs.sort((p, q) => p - q);
      let runs = [];
      for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > 6) runs.push([xs[i], xs[i + 1]]);
      for (const z of W.zones) {
        const zx = rowCuts(z.far, y);
        if (zx.length < 2) continue;
        const z0 = Math.min(...zx);
        const z1 = Math.max(...zx);
        runs = runs.flatMap(([a, b]) => (z1 <= a || z0 >= b ? [[a, b]] : [[a, z0], [z1, b]].filter(([c, d]) => d - c > 6)));
      }
      if (!runs.length) continue;
      runs.sort((a, b) => a[0] - b[0]);
      if (flip) runs.reverse();
      for (const [a, b] of runs) out.push(...(flip ? [[b, y], [a, y]] : [[a, y], [b, y]]));
      flip = !flip;
    }
    return out;
  }

  // Which end to start from. The lanes come out south to north; flown that
  // way regardless, a search began in whichever corner that happened to be,
  // usually the far one, with every aircraft crossing the whole area to get
  // there. They start instead from the side nearest where somebody was last
  // seen (a report marker in or near the area), or failing that the side
  // nearest the pad, so the first ground covered is the likeliest and
  // nothing is overflown on the way to work.
  function orderedLanes(pts, step) {
    const L = lanes(pts, step);
    if (L.length < 4) return L;
    const near = (q) => Math.min(...pts.map((p) => Math.hypot(p[0] - q.x, p[1] - q.y)));
    const report = W.markers.filter((m) => m.by === "REPORT" && (inPoly(pts, m.x, m.y) || near(m) < 150)).sort((a, b) => b.t - a.t)[0];
    const from = report ?? W.home;
    const d = (i) => Math.hypot(L[i][0] - from.x, L[i][1] - from.y);
    const head = Math.min(d(0), d(1));
    const tail = Math.min(d(L.length - 1), d(L.length - 2));
    return tail < head ? L.reverse() : L;
  }

  // ---- Searching outward from a point ------------------------------------------------
  //
  // A report gives a place and not an area. The quick answer to it is to go
  // there and work outward: rings 40 m apart round the last contact, cut
  // into one wedge per aircraft, each flown back and forth and one ring
  // further out each time. Nothing has to be drawn first, and somebody just
  // past the edge of a guessed shape is not missed because of the guess.
  // If the operator says which way they went, every ring is centred further
  // that way than the one inside it, so that side is covered first and
  // furthest; the wedge straddling that way is the middle aircraft's.
  const OUT_R = 520; // how far out one pass goes before it starts again
  const OUT_STEP = 40;
  const OUT_LEAN = 0.55; // how far a ring's centre moves for each metre of radius
  function outwardRing(o, r, a0, a1) {
    const cx = o.x + (o.dir ? o.dir.x * r * OUT_LEAN : 0);
    const cy = o.y + (o.dir ? o.dir.y * r * OUT_LEAN : 0);
    const m = Math.max(1, Math.ceil((Math.abs(a1 - a0) * r) / OUT_STEP));
    const B = W.bounds;
    return Array.from({ length: m + 1 }, (_, j) => {
      const g = a0 + ((a1 - a0) * j) / m;
      return [clamp(cx + Math.sin(g) * r, B.x0 + 30, B.x1 - 30), clamp(cy + Math.cos(g) * r, B.y0 + 30, B.y1 - 30)];
    });
  }
  function planOutward(a, n) {
    const o = a.outward;
    // Where each aircraft had got to, as a share of its wedge, so that
    // saying which way they went does not send anybody back to the start.
    const was = (a.seats ?? []).map((s2) => ({ robot: s2.robot, share: (s2.idx - s2.from) / Math.max(1, s2.to - s2.from), passes: s2.passes }));
    const base = o.dir ? Math.atan2(o.dir.x, o.dir.y) : 0;
    const w = (2 * Math.PI) / n;
    const L = [];
    const seats = [];
    for (let k = 0; k < n; k++) {
      const a0 = base + (k - n / 2) * w;
      const from = L.length;
      let flip = false;
      for (let r = OUT_STEP / 2; r <= o.R; r += OUT_STEP) {
        const ring = outwardRing(o, r, a0, a0 + w);
        L.push(...(flip ? ring.reverse() : ring));
        flip = !flip;
      }
      if ((L.length - from) % 2) L.push([...L[L.length - 1]]);
      const to = L.length;
      const old = was[k];
      const idx = old ? from + 2 * Math.floor((old.share * (to - from)) / 2) : from;
      seats.push({ from, to, idx: Math.min(idx, to - 2), robot: old?.robot ?? null, passes: old?.passes });
    }
    a.lanes = L;
    a.seats = seats;
    a.laneIdx = 0;
    // Its outline: as far as one pass goes.
    a.geom = { type: "area", pts: outwardRing(o, o.R, 0, 2 * Math.PI).slice(0, -1).filter((_, i) => i % 2 === 0) };
  }
  // Which way they went, or null for all round; and optionally a new place
  // to work outward from. The aircraft carry on from as far out as they were.
  W.steerOutward = function (a, { dir, at } = {}) {
    if (!a?.outward) return;
    if (dir !== undefined) {
      const d = dir && Math.hypot(dir.x, dir.y);
      a.outward.dir = d ? { x: dir.x / d, y: dir.y / d } : null;
    }
    if (at) [a.outward.x, a.outward.y] = [at.x, at.y];
    planOutward(a, a.seats?.length || 1);
    for (const id of a.robots) {
      const r = W.robot(id);
      if (!r || r.controller || r.kind === "ptz") continue;
      // On its way or on station: either way, to the new plan from here.
      if (r.role === "station" || (r.role === "relief" && r.target?.label === a.id)) dispatch(r, a, "relief");
    }
    GCS.emit("areas");
  };

  // ---- Keep-out areas ---------------------------------------------------------------
  //
  // A shape nothing of ours flies into: a hospital helipad, a crowd, somebody
  // else's airspace. The autopilot goes round it, a survey leaves it out of
  // its lanes, and whatever was sent to a point inside stops at the edge and
  // says so. Flying by hand is still yours to do; you get told.
  // I route round the shape's convex outline, which is the cautious reading
  // of a shape with a dent in it.
  W.zones = [];
  let zoneSeq = 0;
  const ZONE_MARGIN = 10;
  function hullOf(pts) {
    const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = (list) => {
      const h = [];
      for (const q of list) {
        while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop();
        h.push(q);
      }
      h.pop();
      return h;
    };
    return half(p).concat(half(p.reverse()));
  }
  const centreOf = (pts) => [pts.reduce((n, p) => n + p[0], 0) / pts.length, pts.reduce((n, p) => n + p[1], 0) / pts.length];
  function grown(pts, m) {
    const [cx, cy] = centreOf(pts);
    return pts.map(([x, y]) => {
      const d = Math.hypot(x - cx, y - cy) || 1;
      return [x + ((x - cx) / d) * m, y + ((y - cy) / d) * m];
    });
  }
  const segHit = (a, b, c, d) => {
    const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
    return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
  };
  // Does the straight line from a to b pass through the shape?
  function crosses(poly, a, b) {
    for (let i = 0; i < poly.length; i++) if (segHit(a, b, poly[i], poly[(i + 1) % poly.length])) return true;
    return inPoly(poly, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  }
  // Where a line from the middle of the shape, out through p, leaves it.
  function exitOf(poly, p, toward) {
    const [cx, cy] = centreOf(poly);
    let dx = p[0] - cx;
    let dy = p[1] - cy;
    if (Math.hypot(dx, dy) < 0.5) [dx, dy] = [toward[0] - cx, toward[1] - cy];
    const d = Math.hypot(dx, dy) || 1;
    const far = [cx + (dx / d) * 1e4, cy + (dy / d) * 1e4];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if (!segHit([cx, cy], far, a, b)) continue;
      const den = (far[0] - cx) * (b[1] - a[1]) - (far[1] - cy) * (b[0] - a[0]);
      const t = ((a[0] - cx) * (b[1] - a[1]) - (a[1] - cy) * (b[0] - a[0])) / den;
      return [cx + (far[0] - cx) * t, cy + (far[1] - cy) * t];
    }
    return p;
  }
  // The shortest way from a to b that stays out of one shape: along its
  // (slightly larger) outline. Returns the first place to head for.
  function roundOne(z, a, b) {
    const nodes = [a, ...z.far, b];
    const n = nodes.length;
    const dist = new Array(n).fill(Infinity);
    const prev = new Array(n).fill(-1);
    const done = new Array(n).fill(false);
    dist[0] = 0;
    for (;;) {
      let u = -1;
      for (let i = 0; i < n; i++) if (!done[i] && (u < 0 || dist[i] < dist[u])) u = i;
      if (u < 0 || dist[u] === Infinity || u === n - 1) break;
      done[u] = true;
      for (let v = 0; v < n; v++) {
        if (done[v] || crosses(z.edge, nodes[u], nodes[v])) continue;
        const d = dist[u] + Math.hypot(nodes[u][0] - nodes[v][0], nodes[u][1] - nodes[v][1]);
        if (d < dist[v]) [dist[v], prev[v]] = [d, u];
      }
    }
    let v = n - 1;
    if (prev[v] < 0) return b;
    while (prev[v] > 0) v = prev[v];
    return nodes[v];
  }
  // Where to steer to get to (tx, ty) without entering a keep-out area.
  // held: the place it was sent is inside one, and this is the edge instead.
  function around(r, tx, ty) {
    let held = null;
    for (const z of W.zones) {
      if (inPoly(z.edge, r.x, r.y)) {
        // Already inside (it was drawn over us): out by the shortest way.
        const out = exitOf(z.far, [r.x, r.y], [tx, ty]);
        return { x: out[0], y: out[1], held: null, leaving: z };
      }
    }
    for (const z of W.zones) {
      if (inPoly(z.edge, tx, ty)) {
        [tx, ty] = exitOf(z.far, [tx, ty], [r.x, r.y]);
        held = z;
        break;
      }
    }
    for (const z of W.zones) {
      if (crosses(z.edge, [r.x, r.y], [tx, ty])) {
        const [wx, wy] = roundOne(z, [r.x, r.y], [tx, ty]);
        return { x: wx, y: wy, held, via: true, tx, ty };
      }
    }
    return { x: tx, y: ty, held, tx, ty };
  }
  W.hullOf = hullOf;
  W.inPoly = inPoly;
  W.zoneAt = (x, y) => W.zones.find((z) => inPoly(z.pts, x, y)) ?? null;
  W.zone = (id) => W.zones.find((z) => z.id === id) ?? null;
  function replanSurveys() {
    for (const a of W.areas) if (a.kind === "survey" && !a.done) W.reshapeArea(a, a.geom);
  }
  W.addZone = function (pts, name) {
    const hull = hullOf(pts);
    const edge = grown(hull, ZONE_MARGIN);
    // The pads are where everything lands and charges. A keep-out over them
    // would be a fleet that can never come home.
    if (inPoly(grown(hull, ZONE_MARGIN + 30), W.home.x, W.home.y)) return null;
    const z = { id: `K-${++zoneSeq}`, name: name ?? `Keep-out ${zoneSeq}`, pts, hull, edge, far: grown(hull, ZONE_MARGIN + 6) };
    W.zones.push(z);
    replanSurveys();
    GCS.emit("areas");
    return z;
  };
  W.removeZone = function (z) {
    W.zones = W.zones.filter((x) => x !== z);
    replanSurveys();
    GCS.emit("areas");
  };

  // An aircraft sent home says why. "Returning to charge" at 96% reads as
  // a fault: it was let go because the job ended or somebody relieved it,
  // and the battery had nothing to do with it.
  const homeward = (r) => (r && r.battery < 60 ? "returning to charge" : "returning to the pad");
  const ROLE_TASK = {
    station: (a) => `${a.id} · ${{ watch: "on station", patrol: "patrolling", survey: "surveying", follow: "following" }[a.kind]}`,
    relief: (a) => `${a.id} · relief en route`,
    returning: (a, r) => `${a.id} · ${homeward(r)}`,
    charging: (a) => `${a.id} · charging`,
    ready: (a) => `${a.id} · ready`,
    camera: (a) => `${a.id} · watching`,
    "out of range": (a) => `${a.id} · out of range`,
  };

  function setRole(r, a, role) {
    r.role = role;
    r.task = ROLE_TASK[role](a, r);
  }
  // The task line is set once, when the role is, so circling has to rewrite it.
  W.sayCircling = function (r) {
    const base = r.task.replace(/ · circling$/, "");
    r.task = r.circle ? `${base} · circling` : base;
  };

  // A survey is work that divides; a watch is a post that does not. One
  // aircraft on station was right for every task kind until surveys got
  // more than one assigned, and then four drones covering an area meant
  // one covering it while three watched. So a survey's lanes are cut into
  // contiguous seats, one per aircraft, and a seat remembers how far it
  // got: whoever relieves that aircraft carries on from there rather than
  // starting the block again.
  function seatsFor(a, n) {
    // An outward search cuts its own, one wedge each (planOutward).
    if (a.outward) return a.seats;
    const want = Math.max(1, Math.min(n, a.lanes.length));
    if (a.seats?.length === want) return a.seats;
    // Keep the work already done when the number changes: progress is per
    // lane, so re-cutting is only a re-labelling of who flies what.
    if (a.seats?.some((s2) => s2.done || s2.idx > s2.from)) return a.seats;
    const done = a.seats?.reduce((m, s2) => Math.max(m, s2.idx), 0) ?? 0;
    // Cut by distance to fly, not by number of lanes. Lanes across an
    // odd-shaped park run from a few metres to a few hundred, and equal
    // counts gave one aircraft a corner and another the whole middle: on a
    // search the corner was flown thirteen times while the middle was
    // flown three. Cuts fall between lanes (a lane is two points), at the
    // lane boundary nearest each equal share of the total.
    const L = a.lanes;
    const run = [0];
    for (let i = 1; i < L.length; i++) run.push(run[i - 1] + Math.hypot(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1]));
    const total = run[L.length - 1] || 1;
    const cuts = [0];
    for (let k = 1; k < want; k++) {
      const goal = (total * k) / want;
      let best = -1;
      for (let i = cuts[cuts.length - 1] + 2; i <= L.length - 2 * (want - k); i += 2) {
        // run[i - 1] is the distance flown when the lanes before i are done.
        if (best < 0 || Math.abs(run[i - 1] - goal) < Math.abs(run[best - 1] - goal)) best = i;
      }
      if (best < 0) break;
      cuts.push(best);
    }
    cuts.push(L.length);
    a.seats = [];
    for (let i = 0; i + 1 < cuts.length; i++) {
      const from = cuts[i];
      const to = cuts[i + 1];
      if (from >= to) continue;
      a.seats.push({ from, to, idx: Math.max(from, Math.min(to - 1, done > from ? done : from)), robot: null });
    }
    return a.seats;
  }
  const seatOf = (a, r) => a.seats?.find((s2) => s2.robot === r.id) ?? null;
  function takeSeat(a, r) {
    // Free means unfinished and with nobody working it: an aircraft that has
    // gone home to charge still belongs to the task but has left its block.
    const working = (id) => {
      const o = id && W.robot(id);
      return !!o && o.area === a.id && ["station", "relief"].includes(o.role);
    };
    // The nearest free block to where it is, not the first on the list.
    const start = (s2) => Math.hypot(a.lanes[s2.idx][0] - r.x, a.lanes[s2.idx][1] - r.y);
    const free = (a.seats ?? []).filter((s2) => !s2.done && !working(s2.robot)).sort((p, q) => start(p) - start(q))[0];
    if (free) free.robot = r.id;
    return free;
  }

  // Put a drone to work on station.
  function station(r, a) {
    setRole(r, a, "station");
    if (a.kind === "watch") {
      r.mode = "ORBIT";
      r.orbit = { x: a.geom.x, y: a.geom.y, r: 35, alt: a.alt };
    } else if (a.kind === "patrol") {
      const pts = a.geom.pts;
      r.mode = "PATROL";
      // A closed perimeter goes round; an open line goes back and forth.
      const path = a.geom.closed ? pts : pts.concat(pts.slice(0, -1).reverse().slice(0, -1));
      const near = path.reduce((b, p, i) => (Math.hypot(p[0] - r.x, p[1] - r.y) < Math.hypot(path[b][0] - r.x, path[b][1] - r.y) ? i : b), 0);
      r.route = { path, idx: near, alt: a.alt, loop: true, speed: 8 };
    } else if (a.kind === "follow") {
      r.mode = "FOLLOW";
      r.track = a.geom.ref;
      r.trackAlt = a.alt;
    } else {
      r.mode = "SURVEY";
      const seat = seatOf(a, r) ?? takeSeat(a, r);
      const from = seat ? seat.from : 0;
      const to = seat ? seat.to : a.lanes.length;
      r.route = { path: a.lanes.slice(from, to), idx: seat ? seat.idx - from : (a.laneIdx ?? 0), alt: a.alt, loop: false, speed: r.thermal && a.searching ? W.SPEED.sweep : W.SPEED.survey };
      r.seat = seat ? a.seats.indexOf(seat) : null;
    }
  }

  function dispatch(r, a, role) {
    setRole(r, a, role);
    if (a.kind === "follow") {
      // A moving target: chase it rather than fly to where it was.
      const subject = W.trackable(a.geom.ref);
      if (subject) r.reliefFrom = Math.hypot(subject.x - r.x, subject.y - r.y);
      r.mode = "FOLLOW";
      r.track = a.geom.ref;
      r.trackAlt = a.alt;
      return;
    }
    let target;
    if (a.kind === "survey" && a.lanes.length) {
      // The blocks are cut before anybody sets off, so each aircraft flies
      // to its own. They used to be cut on arrival: the whole crew went to
      // the first lane together and then spread out from there, across
      // ground they were about to survey.
      const crewN = a.robots.map(W.robot).filter((o) => o && o.kind !== "ptz").length;
      seatsFor(a, Math.max(1, Math.min(crewN, a.crew?.find ?? crewN)));
      const seat = seatOf(a, r) ?? takeSeat(a, r);
      const at = a.lanes[seat ? seat.idx : (a.laneIdx ?? 0)];
      target = { x: at[0], y: at[1] };
    } else target = nearestOn(a, r.x, r.y);
    // How far it has to come, kept so the badge can say how close it is.
    r.reliefFrom = Math.hypot(target.x - r.x, target.y - r.y);
    // Getting there is not the same flying as being there. Lanes are flown
    // slowly because the camera has to make something of the ground; the
    // trip out is flown at cruise, and flat out when somebody is missing or
    // something is being followed. (Everything used to move at 9 to 11 m/s
    // whatever it was doing.) The numbers are placeholders for the real
    // airframe's.
    const urgent = a.kind === "follow" || (a.looking?.length ?? 0) > 0;
    r.target = { x: target.x, y: target.y, alt: a.alt, label: a.id, keep: true, speed: urgent ? urgentOf(r) : W.SPEED.cruise };
    // On the pad: it has to get up before it can go anywhere.
    r.launchTo = r.alt < 0.2;
    r.mode = r.launchTo ? "TAKEOFF" : "GUIDED";
  }

  function stepArea(a) {
    if (a.noRunner) {
      a.status = `No runner: ${W.packages[W.packageOf(a.kind)].name} package not installed`;
      a.covered = false;
      return;
    }
    const members = a.robots.map(W.robot).filter(Boolean);
    const drones = members.filter((r) => r.kind === "mu" && r.controller == null);
    const cams = members.filter((r) => r.kind === "ptz" && r.controller == null);

    for (const c of cams) {
      if (a.kind === "survey") {
        setRole(c, a, "out of range");
        c.look = null;
        continue;
      }
      const p = nearestOn(a, c.x, c.y);
      if (Math.hypot(p.x - c.x, p.y - c.y) < 320) {
        setRole(c, a, "camera");
        c.look = p;
        c.mode = "TRACK";
      } else {
        setRole(c, a, "out of range");
        c.look = null;
        c.mode = "SCAN";
      }
    }

    // Survey progress, kept on the command so a relief carries on the lanes.
    let onStation = drones.filter((r) => r.role === "station");
    if (a.kind === "survey") {
      const crewN = Math.max(1, Math.min(drones.length, a.crew?.find ?? drones.length));
      if (a.outward && a.seats && crewN !== a.seats.length) {
        // More aircraft given to a search already under way (or some taken
        // off it): the rings are cut again, one wedge each, and everybody
        // carries on from as far out as they had got. It used to keep the
        // wedges it started with, so an aircraft added later had nothing
        // to fly and sat on the pad as a spare.
        for (const r of onStation) {
          const seat = seatOf(a, r);
          if (seat && r.route) seat.idx = seat.from + r.route.idx;
        }
        planOutward(a, crewN);
        for (const r of drones) if (!r.controller && (r.role === "station" || (r.role === "relief" && r.target?.label === a.id))) dispatch(r, a, "relief");
        onStation = drones.filter((r) => r.role === "station");
        GCS.emit("areas");
      }
      seatsFor(a, crewN);
      for (const r of onStation) {
        const seat = seatOf(a, r);
        if (seat && r.route) seat.idx = seat.from + r.route.idx;
      }
      const flown = a.seats.reduce((n2, s2) => n2 + Math.min(s2.idx - s2.from + (s2.idx >= s2.to - 1 ? 1 : 0), s2.to - s2.from), 0);
      a.laneIdx = flown;
      a.progress = a.lanes.length ? Math.min(1, flown / a.lanes.length) : 1;
      // A block that has been flown stays flown: the aircraft that flew it
      // is free to go home to charge, and the first version kept the survey
      // open forever because it asked where that aircraft was now.
      for (const s2 of a.seats) {
        if (s2.done) continue;
        const r = W.robot(s2.robot);
        if (s2.idx >= s2.to - 1 && r && Math.hypot(r.x - a.lanes[s2.to - 1][0], r.y - a.lanes[s2.to - 1][1]) < 10) {
          s2.done = true;
          // Its block is flown and others are not. It used to sit at the
          // end of its last lane, on station, until the slowest block
          // finished and everybody was sent home together: a minute or
          // more of hovering over nothing. On a map it goes home now. On a
          // search it starts its own block again straight away: covering
          // the ground once is right for a map and wrong for a search,
          // where not finding somebody on the first pass is the normal case
          // and the subject moves. The pass the task reports is the one
          // every block has reached.
          if (a.searching) {
            s2.done = false;
            s2.idx = s2.from;
            s2.passes = (s2.passes ?? 0) + 1;
            a.pass = 1 + Math.min(...a.seats.map((x) => x.passes ?? 0));
            if (r.area === a.id && r.role === "station") station(r, a);
          } else if (a.seats.some((x) => !x.done) && r.area === a.id && r.role === "station") {
            setRole(r, a, "returning");
            r.mode = "RTL";
            r.task = `${a.id} · its block flown · ${homeward(r)}`;
          }
        }
      }
      if (a.seats.length && a.seats.every((s2) => s2.done)) {
        a.done = true;
        a.progress = 1;
      }
    }
    if (a.paused) {
      a.status = "Paused";
      a.covered = true;
      return;
    }
    if (a.done) {
      for (const r of drones) if (r.role === "station" || r.role === "relief") (setRole(r, a, "returning"), (r.mode = "RTL"));
      a.status = "Complete";
      if (a.product === "health") {
        const hs = W.healthSummary(a);
        const pc = (v) => `${Math.round(v * 100)}%`;
        a.status = hs.read ? `Complete · ${pc(hs.healthy)} healthy · ${pc(hs.stressed)} stressed · ${pc(hs.bare)} bare` : "Complete · no plant-health camera flew it";
        W.alert(a, "info", "done", hs.read ? `${a.name} complete · plant health: ${pc(hs.healthy)} healthy, ${pc(hs.stressed)} stressed, ${pc(hs.bare)} bare or dead` : `${a.name} complete · no plant-health reading, no aircraft with the camera flew it`);
      } else
      W.alert(a, "info", "done", `${a.name} complete`);
      if (a.keep === "until done") {
        W.removeArea(a);
        GCS.emit("toast", `${a.id} ${a.name.toLowerCase()} complete · removed`);
      }
      return;
    }

    // Roles move on.
    const covered = onStation.length > 0 || drones.some((r) => r.role === "relief");
    // How many places this task has out at once. A relief arriving at a
    // single-seat task takes over and sends the other home; on a survey cut
    // into several seats it simply takes its own, because each of them is a
    // different piece of the work rather than the same post.
    const seatCount = a.kind === "survey" ? a.seats?.length ?? 1 : 1;
    for (const r of drones) {
      if (r.role === "relief" || (r.role === "station" && r.mode === "GUIDED")) {
        const o = a.kind === "follow" && W.trackable(a.geom.ref);
        const p = a.kind === "survey" ? { x: r.target.x, y: r.target.y } : o ? followSpot(o, r) : nearestOn(a, r.x, r.y);
        if (Math.hypot(p.x - r.x, p.y - r.y) < 25) {
          if (seatCount <= 1) for (const o of onStation) if (o !== r) (setRole(o, a, "returning"), (o.mode = "RTL"));
          station(r, a);
        }
      } else if (r.role === "returning" && r.mode === "LANDED") setRole(r, a, "charging");
      else if (r.role === "charging" && r.battery >= 95) setRole(r, a, "ready");
      else if (covered && (r.role === "ready" || r.role === "charging") && r.alt > 0.2 && r.mode !== "RTL" && r.mode !== "GUIDED") {
        // A spare that's flying (released, or just joined) heads home, once
        // someone else has it covered.
        setRole(r, a, "returning");
        r.mode = "RTL";
      }
    }
    onStation = drones.filter((r) => r.role === "station");
    const relief = drones.find((r) => r.role === "relief");

    // Who could go next: ready first, then charged enough, best battery.
    const spares = drones
      .filter((r) => ["ready", "charging"].includes(r.role) && r.battery >= (r.role === "ready" ? 50 : 70))
      .sort((p, q) => q.battery - p.battery);

    const cur = onStation[0];
    const anchorPt = W.areaAnchor(a);
    const score = (r) => r.battery - (r.alt > 0.2 ? 0 : 30) - Math.hypot(r.x - anchorPt.x, r.y - anchorPt.y) / 20;

    // A survey wants as many out as it has seats, because the seats are
    // the work split up. Everything else wants one on station and the
    // rest in reserve.
    const seats = seatCount;
    if (seats > 1) {
      // Every aircraft out on it is looked after, not only the first: one
      // running low goes home and leaves its block where it got to, and
      // whoever is fit takes up any block that nobody is working.
      for (const r of onStation) {
        if (r.battery < a.relieveAt) {
          setRole(r, a, "returning");
          r.mode = "RTL";
        }
      }
      const out = drones.filter((r) => r.role === "station" || r.role === "relief");
      const open = a.seats.filter((s2) => !s2.done && !out.some((r) => r.id === s2.robot)).length;
      if (open > 0) {
        const idle = drones
          .filter((r) => ["ready", "charging"].includes(r.role) && r.battery > (r.alt > 0.2 ? 40 : 60) && !r.controller)
          .sort((p, q) => score(q) - score(p));
        for (const r of idle.slice(0, open)) dispatch(r, a, "relief");
      }
    } else if (!cur && !relief && drones.length) {
      // Nobody on it: the best robot available goes, even half-charged;
      // one already flying (and charged enough) before one on the pad.
      const any = drones.filter((r) => r.battery > 35).sort((p, q) => score(q) - score(p))[0];
      if (any) dispatch(any, a, "relief");
    } else if (cur && !relief && cur.battery < a.relieveAt && drones.length > 1) {
      const next = spares[0];
      if (next) {
        dispatch(next, a, "relief");
        W.alert(a, "info", `relief-${cur.id}-${Math.floor(W.t)}`, `${next.name} relieving ${cur.name} (${Math.round(cur.battery)}%)`);
      }
    }
    if (seats <= 1 && cur && cur.battery < 15) {
      setRole(cur, a, "returning");
      cur.mode = "RTL";
      W.alert(a, "warn", `gap-${Math.floor(W.t / 30)}`, `${cur.name} left with no relief: coverage gap`);
    }

    // Status line and coverage.
    const st = drones.find((r) => r.role === "station");
    const rel = drones.find((r) => r.role === "relief");
    const watchingCams = cams.filter((c) => c.role === "camera");
    const parts = [];
    if (st) parts.push(`${st.name} on station (${Math.round(st.battery)}%)`);
    if (rel) parts.push(`${rel.name} en route`);
    if (watchingCams.length) parts.push(watchingCams.map((c) => c.name).join(", "));
    if (a.kind === "survey") parts.push(`${Math.round(a.progress * 100)}%`);
    if (a.product === "health") {
      // Whatever is under an aircraft with the camera gets read, a swath
      // as wide as the lanes are apart.
      const S = W.HEALTH_CELL;
      const readers = drones.filter((r) => r.ndvi && r.role === "station" && r.alt > 5);
      for (const r of readers) {
        for (let x = Math.floor((r.x - 22) / S) * S + S / 2; x < r.x + 22; x += S) {
          for (let y = Math.floor((r.y - 22) / S) * S + S / 2; y < r.y + 22; y += S) {
            const k = `${x},${y}`;
            if (W.health.has(k) || Math.hypot(x - r.x, y - r.y) > 22 || !W.inArea(a, x, y)) continue;
            W.health.set(k, { x, y, v: W.ndviAt(x, y), t: W.t, by: r.id });
          }
        }
      }
      const hs = W.healthSummary(a);
      if (!drones.some((r) => r.ndvi)) parts.push("no plant-health camera on it");
      else if (hs.read) parts.push(`plant health ${Math.round((hs.read / (hs.total || 1)) * 100)}% read`);
    }
    // People it decided were not who you are looking for. Worth saying:
    // a search that quietly skipped eleven people is a search you would
    // want to know had skipped eleven people.
    if (a.passed) parts.push(`${a.passed} passed over`);
    if (a.searching && (a.pass ?? 1) > 1) parts.push(`pass ${a.pass}`);
    a.covered = !!st || watchingCams.length > 0;
    a.status = parts.length ? parts.join(" · ") : "NOT COVERED";
    // Not while somebody is on the way to it and it is new: a search sent
    // a few seconds ago is not uncovered, it is in the air. (Every task
    // whose aircraft took more than 15 s to arrive used to warn.)
    const coming = W.t - a.created < 90 && a.robots.some((id) => W.robot(id)?.role === "relief");
    if (!a.covered && !coming && W.t - a.created > 15) W.alert(a, "warn", "uncovered", `${a.name} not covered`);
    if (a.covered) a.flags.uncovered = false;
  }

  // ---- Simulation -------------------------------------------------------

  // Fly toward a point, easing in; returns the remaining horizontal distance.
  // Metres a second: working a survey lane, going somewhere, and going
  // somewhere because it matters.
  W.SPEED = { survey: 9, sweep: 15, cruise: 16, urgent: 22 };
  // The Tau: about 12 m/s is its ordinary pace and it tops out at about
  // 35. The lane speed is still a guess, and the thermal sweep is held to
  // the ordinary pace rather than above it.
  if (SNOW) W.SPEED = { survey: 9, sweep: 12, cruise: 12, urgent: 35 };
  // Flat out is the Tau's 35 only for a Tau: a Mu in the snow world keeps
  // the town's figure. Both are placeholders.
  const urgentOf = (r) => (SNOW && r.airframe !== "tau" ? 22 : W.SPEED.urgent);
  const BRAKE = 4; // m/s², against the 5 it can change its velocity by
  function flyToward(r, tx, ty, talt, speed, dt) {
    let arrived = false;
    if (W.zones.length) {
      const w = around(r, tx, ty);
      if (w.held) {
        // Sent somewhere inside a keep-out area: the edge is as far as it
        // goes, and being there counts as having got there, so a route with
        // one point inside carries on to the next.
        r.edgeAt = W.t;
        r.edgeOf = w.held;
        arrived = Math.hypot(w.tx - r.x, w.ty - r.y) < 5;
      }
      [tx, ty] = [w.x, w.y];
      if (w.via) {
        // Going round: hold speed past the corner rather than stopping on it.
        const d2 = Math.hypot(tx - r.x, ty - r.y);
        if (d2 < 6 && d2 > 0.01) [tx, ty] = [r.x + ((tx - r.x) / d2) * 12, r.y + ((ty - r.y) / d2) * 12];
        const dx2 = tx - r.x;
        const dy2 = ty - r.y;
        const dd = Math.hypot(dx2, dy2);
        approachVelocity(r, (dx2 / dd) * Math.min(speed, 9), (dy2 / dd) * Math.min(speed, 9), dt, 5);
        r.vz = clamp(talt - r.alt, -3, 3);
        turnToward(r, Math.atan2(dx2, dy2), dt);
        return Math.hypot(w.tx - r.x, w.ty - r.y) + 20;
      }
    }
    const dx = tx - r.x;
    const dy = ty - r.y;
    const d = arrived ? 0 : Math.hypot(dx, dy);
    // Slow down in time to stop on the point. It used to ease off only
    // over the last 50 m whatever it was doing, which is enough from 12 m/s
    // and nowhere near enough from 35: it went through its survey start at
    // 31 m/s and had to come back for it. Now it brakes from as far out as
    // its speed needs (v² = 2·a·d, a little inside what it can pull).
    const left = Math.hypot(dx, dy);
    const want = Math.min(speed, left * 0.7, Math.sqrt(2 * BRAKE * left));
    const wx = Math.hypot(dx, dy) > 0.01 ? (dx / Math.hypot(dx, dy)) * want : 0;
    const wy = Math.hypot(dx, dy) > 0.01 ? (dy / Math.hypot(dx, dy)) * want : 0;
    approachVelocity(r, wx, wy, dt, 5);
    r.vz = clamp(talt - r.alt, -3, 3);
    if (Math.hypot(dx, dy) > 3) turnToward(r, Math.atan2(dx, dy), dt);
    return d;
  }

  function approachVelocity(r, wx, wy, dt, accel) {
    const ax = wx - r.vx;
    const ay = wy - r.vy;
    const a = Math.hypot(ax, ay);
    const step = accel * dt;
    const k = a > step && a > 0 ? step / a : 1;
    r.vx += ax * k;
    r.vy += ay * k;
  }

  function turnToward(r, h, dt, rate = 1.8) {
    const d = angDiff(r.hdg, h);
    r.hdg += clamp(d, -rate * dt, rate * dt);
  }

  function aimAt(r, p, dt, rate = 1.5) {
    turnToward(r, Math.atan2(p.x - r.x, p.y - r.y), dt, rate);
    const below = W.zOf(r) - (p.z ?? W.groundZ(p.x, p.y));
    const want = -Math.atan2(below, Math.max(1, Math.hypot(p.x - r.x, p.y - r.y))) / D2R;
    r.gimbal += clamp(want - r.gimbal, -40 * dt, 40 * dt);
  }

  function followRoute(r, dt) {
    const m = r.route;
    const [tx, ty] = m.path[Math.min(m.idx, m.path.length - 1)];
    if (flyToward(r, tx, ty, m.alt, m.speed ?? 9, dt) < 4) {
      if (m.idx < m.path.length - 1) m.idx++;
      else if (m.loop) m.idx = 0;
    }
  }

  // Manual input from the app, -1..1 each; precision slows everything.
  W.manualInput = { fwd: 0, right: 0, up: 0, yaw: 0, gimbal: 0 };

  // Camera only: sticks pan, tilt and zoom. A PTZ camera, or a drone's
  // camera while the drone keeps flying its task (it yaws to pan).
  function stepCamera(r, dt, precision) {
    const inp = W.manualInput;
    const k = (precision ? 0.3 : 1) / r.zoom;
    r.hdg += (inp.yaw + inp.right) * 1.2 * k * dt;
    r.gimbal = clamp(r.gimbal + (inp.gimbal + inp.fwd) * 50 * k * dt, -90, 20);
    r.zoom = clamp(r.zoom * Math.exp(inp.up * 1.2 * dt), 1, 12);
  }

  function stepManual(r, dt, precision) {
    const inp = W.manualInput;
    if (r.kind === "ptz") return stepCamera(r, dt, precision);
    const vmax = precision ? 3.5 : 14;
    const s = Math.sin(r.hdg);
    const c = Math.cos(r.hdg);
    const grounded = r.alt <= 0.05 && inp.up <= 0;
    const wx = grounded ? 0 : (s * inp.fwd + c * inp.right) * vmax;
    const wy = grounded ? 0 : (c * inp.fwd - s * inp.right) * vmax;
    approachVelocity(r, wx, wy, dt, precision ? 6 : 12);
    r.vz = inp.up * (precision ? 1.5 : 4);
    if (!grounded) r.hdg += inp.yaw * (precision ? 0.6 : 1.6) * dt;
    r.gimbal = clamp(r.gimbal + inp.gimbal * (precision ? 25 : 60) * dt, -90, 20);
  }

  function stepCar(car, dt) {
    const [tx, ty] = car.path[car.idx];
    const dx = tx - car.x;
    const dy = ty - car.y;
    const d = Math.hypot(dx, dy);
    if (d < 1) {
      car.idx = (car.idx + 1) % car.path.length;
      return;
    }
    const step = Math.min(d, car.speed * dt);
    car.x += (dx / d) * step;
    car.y += (dy / d) * step;
    car.hdg += angDiff(car.hdg, Math.atan2(dx, dy)) * Math.min(1, dt * 4);
  }

  function stepPtz(r, dt, yours, precision, held) {
    if (yours) return stepManual(r, dt, precision);
    if (held) return stepCamera(r, dt, precision);
    if (r.look) {
      aimAt(r, r.look, dt, 1.2);
      return;
    }
    // Idle sweep about its base heading.
    r.hdg = r.scanBase + Math.sin(W.t * 0.15 + r.x) * 0.7;
    r.zoom += (1 - r.zoom) * Math.min(1, dt);
  }

  // ---- Mesh network --------------------------------------------------------
  //
  // Every drone carries a mesh radio; the PTZ camera masts are the wired
  // endpoints (gateways to the GCS). The radios are half-duplex on one
  // channel: a node can't send and receive at once, so each extra hop
  // spends airtime again and end-to-end throughput falls with every relay
  // (1 / Σ 1/rate per hop). Routes are chosen by expected transmission time
  // (ETX / rate), which prefers a few good hops over many poor ones.

  // Every outage the fleet has had this session: where it started, which
  // aircraft, and how long it lasted. Kept rather than aged out, because
  // the thing worth seeing is the pattern they make.
  W.dropouts = [];
  W.DROPOUT_KEEP = 400;
  let dropSeq = 0;

  // Open country, a proper mast and a bigger aircraft carry a link a good
  // deal further than a town does. The country figure is a stand-in until
  // there is a measured one for the Tau. The picture starts to break up at
  // about three quarters of it and the route goes at about 0.94 of it, so
  // the video is lost before the aircraft is.
  const MESH_RANGE = SNOW ? 3000 : 460; // metres where a link fades out
  const RATES = [2, 4, 8, 12, 16, 20, 25]; // Mb/s, by link quality
  W.mesh = { nodes: [], edges: [], routes: new Map(), t: -1 };
  W.isGateway = (r) => r.kind === "ptz";

  // Does a straight radio path pass through buildings taller than the line,
  // or through the hill? za, zb are heights in the world.
  const HB = W.hillBox;
  function obstructed(a, b, za, zb) {
    let n = 0;
    // The hill: sample the path where it crosses the hill's box.
    if (Math.max(a.x, b.x) > HB.x0 && Math.min(a.x, b.x) < HB.x1 && Math.max(a.y, b.y) > HB.y0 && Math.min(a.y, b.y) < HB.y1 && Math.min(za, zb) < HB.z1) {
      for (let k = 1; k < 24; k++) {
        const t = k / 24;
        if (za + (zb - za) * t < W.groundZ(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)) {
          n += 2;
          break;
        }
      }
    }
    for (const bl of W.buildings) {
      if (n >= 2) break;
      // Cheap reject: building centre far from the segment.
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const L2 = dx * dx + dy * dy || 1;
      const t = clamp(((bl.x - a.x) * dx + (bl.y - a.y) * dy) / L2, 0, 1);
      const px = a.x + dx * t;
      const py = a.y + dy * t;
      if (Math.abs(px - bl.x) > bl.w / 2 || Math.abs(py - bl.y) > bl.d / 2) continue;
      if (za + (zb - za) * t < bl.base + bl.h) n++;
    }
    return Math.min(n, 2);
  }

  // Link quality 0..1 between two nodes: distance, buildings in the way,
  // and a node sitting on the ground (or a pad) losing its Fresnel zone.
  function linkQuality(a, b) {
    const za = W.zOf(a) + Math.max(0, 1.5 - a.alt);
    const zb = W.zOf(b) + Math.max(0, 1.5 - b.alt);
    const d = Math.hypot(a.x - b.x, a.y - b.y, za - zb);
    let q = 1 - (d / MESH_RANGE) ** 2;
    if (q <= 0) return 0;
    q -= obstructed(a, b, za, zb) * 0.28;
    if (a.alt < 3 || b.alt < 3) q -= 0.15;
    // A little fading, so it's alive.
    q += Math.sin(W.t * 0.7 + (a.x + b.y) * 0.05) * 0.04;
    return clamp(q, 0, 1);
  }
  const rateOf = (q) => RATES[Math.min(RATES.length - 1, Math.floor(q * RATES.length))];

  function stepMesh() {
    // (An aircraft whose link has been cut for a demonstration takes no part.)
    const nodes = W.robots.filter((r) => (r.kind === "ptz" || r.kind === "mu") && !(r.jamUntil > W.t));
    for (const r of W.robots) if (r.jamUntil > W.t) r.mesh = null;
    const edges = [];
    const adj = new Map(nodes.map((n) => [n.id, []]));
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        if (W.isGateway(a) && W.isGateway(b)) continue; // wired to each other
        const q = linkQuality(a, b);
        if (q < 0.12) continue;
        const e = { a: a.id, b: b.id, q, rate: rateOf(q), load: 0 };
        edges.push(e);
        // Expected transmission time per Mb: ETX (1/q²) over the PHY rate.
        const cost = 1 / (q * q) / e.rate;
        adj.get(a.id).push({ to: b.id, cost, e });
        adj.get(b.id).push({ to: a.id, cost, e });
      }
    }
    // Dijkstra from every gateway at once.
    const dist = new Map(nodes.map((n) => [n.id, Infinity]));
    const prev = new Map();
    const open = new Set(nodes.map((n) => n.id));
    for (const n of nodes) if (W.isGateway(n)) dist.set(n.id, 0);
    while (open.size) {
      let u = null;
      for (const id of open) if (u == null || dist.get(id) < dist.get(u)) u = id;
      if (dist.get(u) === Infinity) break;
      open.delete(u);
      for (const { to, cost, e } of adj.get(u)) {
        if (W.isGateway(W.robot(to))) continue;
        const nd = dist.get(u) + cost;
        if (nd < dist.get(to)) {
          dist.set(to, nd);
          prev.set(to, { via: u, e });
        }
      }
    }
    const routes = new Map();
    for (const n of nodes) {
      if (W.isGateway(n)) continue;
      if (!prev.has(n.id)) {
        routes.set(n.id, null);
        continue;
      }
      const path = [n.id];
      const hops = [];
      let id = n.id;
      while (prev.has(id)) {
        const { via, e } = prev.get(id);
        hops.push(e);
        path.push(via);
        id = via;
      }
      for (const e of hops) e.load++;
      // Half-duplex relaying: the airtime of every hop adds up.
      const mbps = 1 / hops.reduce((s, e) => s + 1 / (e.rate * e.q), 0);
      routes.set(n.id, { path, hops, gateway: id, mbps, q: Math.min(...hops.map((e) => e.q)) });
    }
    for (const n of nodes) {
      if (W.isGateway(n)) {
        n.link = 100;
        continue;
      }
      const rt = routes.get(n.id);
      n.mesh = rt;
      // Link health as a percentage: what the route can carry against what
      // a camera feed plus control wants (about 12 Mb/s).
      n.link = rt ? clamp((rt.mbps / 12) * 100, 3, 100) : 0;
      n.relaying = 0;
    }
    for (const rt of routes.values()) if (rt) for (const id of rt.path.slice(1, -1)) W.robot(id).relaying++;
    W.mesh = { nodes, edges, routes, t: W.t };
  }

  W.step = function (dt, ctx) {
    if (!(dt > 0)) return;
    W.t += dt;
    if (W.t - W.mesh.t > 0.5) stepMesh();
    for (const d of W.detections) if (W.t - d.t > W.DET_EXPIRE) W.removeMark(d);
    for (const car of W.cars) stepCar(car, dt);
    stepTraffic(dt);
    for (const p of W.tak) stepTak(p, dt);
    for (const p of W.people) stepWalker(p, dt);
    for (const a of [...W.areas]) stepArea(a);

    // Touching the sticks takes the camera you have from its autopilot.
    const mi = W.manualInput;
    if (Math.max(...Object.values(mi).map(Math.abs)) > 0.05) for (const r of W.robots) if (r.camCtl === ctx.me) r.camHeld = true;

    for (const r of W.robots) {
      const yours = r.controller === ctx.me;
      if (r.kind === "ptz") {
        stepPtz(r, dt, yours, ctx.precision, r.camCtl === ctx.me && r.camHeld);
        detect(r);
        continue;
      }
      // Someone has just the camera: the autopilot flies, and points it too
      // until they take it.
      const cam = !yours && r.camCtl === ctx.me && r.camHeld;
      const aim = cam && [r.hdg, r.gimbal];
      switch (true) {
        // ---- What an aircraft does when its link has been gone a while ----
        //
        // It used to fly on its last orders whatever they were. What it
        // should do depends on what it was doing, so that is what decides:
        //   flown by hand      it holds where it is (nobody's hands reach it)
        //   following          it keeps following (losing them is worse)
        //   on a survey/search it finishes the lane it is on, then goes back
        //                      to where it last had a link and waits there
        //   anything else      it comes home
        // and when the link returns it goes back to what it was doing.
        case r.lostPlan === "hold":
          approachVelocity(r, 0, 0, dt, 4);
          r.vz = 0;
          break;
        case r.lostPlan === "regain": {
          const back = r.linkAt ?? r.home;
          flyToward(r, back.x, back.y, r.route?.alt ?? Math.max(r.alt, 38), W.SPEED.cruise, dt);
          break;
        }
        case yours:
          stepManual(r, dt, ctx.precision);
          break;
        case r.controller != null:
          // Another operator, flying it by hand (scripted here).
          if (r.hand) {
            r.route = r.hand;
            followRoute(r, dt);
          } else approachVelocity(r, 0, 0, dt, 4);
          break;
        case !!r.cue && r.controller == null: {
          // Sent off its lane to look at something a thermal aircraft
          // found: round it until the daylight camera can say what it is,
          // a few seconds more for the operator's picture, then back to
          // the lane it left.
          const d = r.mode === "SURVEY" ? W.detections.find((x) => x.id === r.cue.det) : null;
          const made = d && !heatOnly(d);
          if (made && r.cue.madeAt == null) r.cue.madeAt = W.t;
          if (!d || W.t > r.cue.until || (made && W.t > r.cue.madeAt + 8)) {
            r.cue = null;
            r.task = `${r.area} · surveying`;
            break;
          }
          const ang = Math.atan2(r.x - d.x, r.y - d.y) + 0.6;
          const far = Math.hypot(r.x - d.x, r.y - d.y) > 60;
          flyToward(r, d.x + Math.sin(ang) * 28, d.y + Math.cos(ang) * 28, r.route?.alt ?? 38, far ? urgentOf(r) : 12, dt);
          aimAt(r, d, dt, 2.5);
          r.task = `${r.area} · checking a heat source`;
          break;
        }
        case r.mode === "FOLLOW": {
          const o = W.trackable(r.track);
          if (!o) {
            r.mode = "LOITER";
            r.circle = false;
            r.hold = { x: r.x, y: r.y, alt: r.alt };
            break;
          }
          // Lost them: fly the band of the uncertainty circle rather than
          // hovering over the place they used to be, and look along the
          // ground you are crossing rather than at the empty middle.
          const lost = W.lostRadius(o);
          if (lost > 0) {
            const band = Math.max(30, lost * 0.75);
            const ang = Math.atan2(r.x - o.x, r.y - o.y) + 0.5;
            flyToward(r, o.x + Math.sin(ang) * band, o.y + Math.cos(ang) * band, Math.max(r.trackAlt ?? 35, 45), 15, dt);
            aimAt(r, { x: r.x + (o.x - r.x) * 0.3, y: r.y + (o.y - r.y) * 0.3 }, dt, 2.5);
            r.task = `lost · searching ${Math.round(lost)} m`;
            r.lostSpread = o.v;
            W.alert(r, "warn", "lost", `lost ${W.trackableName(r.track)} · searching ${Math.round(lost)} m around the last sighting`, { x: o.x, y: o.y });
            break;
          }
          r.flags.lost = false;
          const p = followSpot(o, r);
          flyToward(r, p.x, p.y, r.trackAlt ?? 35, 15, dt);
          aimAt(r, o, dt, 2.5);
          break;
        }
        case r.mode === "AUTO":
          r.route = r.mission;
          followRoute(r, dt);
          break;
        case r.mode === "PATROL" || r.mode === "SURVEY":
          followRoute(r, dt);
          break;
        case r.mode === "GUIDED":
          if (flyToward(r, r.target.x, r.target.y, r.target.alt, r.target.speed ?? 11, dt) < 2 && !r.target.keep) {
            r.mode = "LOITER";
            r.hold = { x: r.target.x, y: r.target.y, alt: r.target.alt };
            r.task = `Holding · ${r.target.label ?? "point"}`;
          }
          break;
        case r.mode === "ORBIT": {
          const o = r.orbit;
          const ang = Math.atan2(r.x - o.x, r.y - o.y) + (8 / o.r) * dt * 1.5;
          flyToward(r, o.x + Math.sin(ang) * o.r, o.y + Math.cos(ang) * o.r, o.alt, 8, dt);
          aimAt(r, o, dt, 2.5);
          break;
        }
        case r.mode === "RTL": {
          const slot = { x: r.home.x + (W.robots.indexOf(r) - 2.5) * 6, y: r.home.y };
          if (r.alt < 38 && Math.hypot(r.x - slot.x, r.y - slot.y) > 20) {
            r.vx *= 0.9;
            r.vy *= 0.9;
            r.vz = 3;
          } else if (flyToward(r, slot.x, slot.y, Math.max(r.alt, 38), W.SPEED.cruise, dt) < 1.5) {
            r.mode = "LAND";
          }
          break;
        }
        case r.mode === "LAND":
          approachVelocity(r, 0, 0, dt, 4);
          r.vz = -clamp(r.alt * 0.5, 0.6, 2.5);
          if (r.alt <= 0.05) {
            r.mode = "LANDED";
            if (!r.area) r.task = "Landed";
          }
          break;
        case r.mode === "TAKEOFF":
          approachVelocity(r, 0, 0, dt, 4);
          r.vz = 3;
          if (r.alt >= 30) {
            // Launched to go somewhere: carry on to it rather than sitting
            // in the hover. A task that dispatched a drone off the pad used
            // to watch it climb to thirty metres and stop there, which is
            // most of why picking four aircraft got you one.
            if (r.launchTo && r.target) {
              r.launchTo = false;
              r.mode = "GUIDED";
            } else {
              r.mode = "LOITER";
              r.hold = { x: r.x, y: r.y, alt: 30 };
            }
          }
          break;
        case r.mode === "LANDED":
          r.vx = r.vy = r.vz = 0;
          break;
        default: // LOITER
          flyToward(r, r.hold.x, r.hold.y, r.hold.alt, 6, dt);
      }
      if (r.look && !yours && r.controller == null) aimAt(r, r.look, dt);
      if (cam) {
        [r.hdg, r.gimbal] = aim;
        stepCamera(r, dt, ctx.precision);
      }

      r.x += r.vx * dt;
      r.y += r.vy * dt;
      r.alt = Math.max(0, r.alt + r.vz * dt);
      if (W.zones.length) {
        // Told once on the way in, and again if it comes back.
        const z = r.alt > 1 ? W.zones.find((k) => inPoly(k.pts, r.x, r.y)) : null;
        if (z && !r.flags["keepout"]) W.alert(r, yours ? "crit" : "warn", "keepout", `${r.name} is inside ${z.name}${yours ? " · you are flying it" : ""}`, { x: r.x, y: r.y });
        else if (!z && r.flags["keepout"]) delete r.flags["keepout"];
        if (r.edgeAt != null && W.t - r.edgeAt < 1) {
          W.alert(r, "warn", "keepout-edge", `${r.name} is holding outside ${r.edgeOf.name} · where it was sent is inside`, { x: r.x, y: r.y });
        } else if (r.flags["keepout-edge"] && (r.edgeAt == null || W.t - r.edgeAt > 8)) delete r.flags["keepout-edge"];
      }
      // Holding height above ground: follow the terrain, smoothly in the air
      // (it climbs the glacis, it doesn't jump the rampart walls), exactly
      // when landed. alt is measured from that.
      {
        const g = W.groundZ(r.x, r.y);
        r.gz = r.alt < 0.2 ? g : r.gz + clamp(g - r.gz, -4 * dt, 4 * dt);
        // Never below the ground: running into the slope pushes it up.
        if (r.gz + r.alt < g) r.alt = g - r.gz;
        // Clear of buildings: it climbs over a roof in its way, and whatever
        // set its height brings it back down once past. Assumes a drone
        // knows building heights (map data or its own sensing); see the
        // README's open questions. Not while it's landing or on the ground.
        if (r.alt > 0.2 && !["LAND", "LANDED"].includes(r.mode)) {
          const need = W.clearZ(r);
          // At most CLEAR_UP m/s, so a roof that comes into its way in a
          // turn is a hard climb, not a jump.
          if (r.gz + r.alt < need) r.alt = Math.min(need - r.gz, r.alt + CLEAR_UP * dt);
        }
      }

      const flying = r.alt > 0.2;
      const onPad = !flying && Math.hypot(r.x - W.home.x, r.y - W.home.y) < 40;
      if (flying) r.battery = Math.max(0, r.battery - r.drain * dt * (yours ? 1.3 : 1));
      else if (onPad) r.battery = Math.min(100, r.battery + W.chargeRate * dt);

      r.trailT += dt;
      // About two minutes of where it's been.
      if (r.trailT > 1 && flying) {
        r.trailT = 0;
        r.trail.push([r.x, r.y]);
        if (r.trail.length > 120) r.trail.shift();
      }

      // Alerts, with hysteresis. A robot backing a task has its
      // battery handled by the command's rotation, so it doesn't nag.
      const RULES = W.alertRules;
      if (!r.area && flying) {
        if (r.battery < RULES.batWarn) W.alert(r, "warn", "bat25", `Battery low (${Math.round(r.battery)}%) · RTL recommended`);
        if (r.battery < RULES.batCrit) W.alert(r, "crit", "bat15", `Battery critical (${Math.round(r.battery)}%)`);
      }
      if (r.battery > RULES.batClear) r.flags.bat25 = r.flags.bat15 = false;
      // A battery failsafe is over once it's back on the ground.
      if (!flying) r.flags.autortl = false;
      if (r.battery < 8 && !["RTL", "LAND", "LANDED"].includes(r.mode) && r.controller == null) {
        r.mode = "RTL";
        W.alert(r, "crit", "autortl", "Battery failsafe: returning to launch");
      }
      if (r.kind === "mu") {
        const m = r.mesh;
        // When the route went, and when it came back: a dropout has to last
        // before it is worth saying, and a recovery has to hold before the
        // alert is over. Without the second one a single good mesh step in
        // the middle of an outage cleared it and the next step raised it.
        // Where the mesh actually fails. An alert can tell you a route went
        // and a list can tell you it went five times; neither can tell you
        // it goes in the same place every lap, which is what the measurements
        // showed and what an operator would want to plan around. So every
        // outage is kept with where it started and how long it lasted.
        if (!m && r.meshLost == null) {
          W.dropouts.unshift({ id: ++dropSeq, robot: r.id, x: r.x, y: r.y, alt: r.alt, t: W.t, until: null });
          if (W.dropouts.length > W.DROPOUT_KEEP) W.dropouts.length = W.DROPOUT_KEEP;
        }
        if (m && r.meshLost != null) {
          const d = W.dropouts.find((q) => q.robot === r.id && q.until == null);
          if (d) d.until = W.t;
        }
        r.meshLost = m ? null : (r.meshLost ?? W.t);
        r.meshSince = m ? (r.meshSince ?? W.t) : null;
        const down = r.meshLost == null ? 0 : W.t - r.meshLost;
        if (m) r.linkAt = { x: r.x, y: r.y };
        // Past the point where an outage stops being routine, it acts.
        const airborne = r.alt > 3 && !["RTL", "LAND", "LANDED"].includes(r.mode);
        if (down > RULES.noRouteCrit && !r.lostPlan && airborne) {
          if (yours) r.lostPlan = "hold";
          else if (r.controller != null) r.lostPlan = null;
          else if (r.mode === "FOLLOW") r.lostPlan = "follow";
          else if (r.mode === "SURVEY") r.lostPlan = "lane";
          else {
            r.lostPlan = "home";
            r.lostFrom = r.area ?? null;
            r.mode = "RTL";
            r.task = "No link · coming home";
          }
        }
        // On a lane: flown to its end (the points go in pairs, start then
        // end), and then back toward the link.
        if (r.lostPlan === "lane" && (!r.route || r.route.idx % 2 === 0 || r.mode !== "SURVEY")) r.lostPlan = r.mode === "SURVEY" ? "regain" : null;
        if (r.lostPlan === "regain") r.task = `${r.area ?? ""} · no link, going back into range`.trim();
        // The link is back and has held: on with what it was doing.
        if (r.lostPlan && r.meshSince != null && W.t - r.meshSince > 3) {
          const plan = r.lostPlan;
          r.lostPlan = null;
          if (plan === "home") {
            const a = r.lostFrom && W.area(r.lostFrom);
            r.lostFrom = null;
            // (It may have got all the way home and landed by then.)
            if (a && !a.done && a.robots.includes(r.id) && r.battery > 40 && ["RTL", "LAND", "LANDED"].includes(r.mode)) dispatch(r, a, "relief");
          }
        }
        const doing = { hold: "holding where it is", follow: "still following", lane: "finishing its lane, then back into range", regain: "going back into range", home: "coming home" }[r.lostPlan] ?? "flying on its last orders";
        if (down > RULES.noRouteHold) {
          const bad = down > RULES.noRouteCrit;
          const said = W.alert(r, bad ? "crit" : "warn", "nolink", `No mesh route to a gateway · ${Math.round(down)} s, ${doing}`);
          // Already on the list and the outage has gone past the point where
          // it stops being routine: the row is raised rather than repeated.
          if (!said && bad) {
            const open = W.alerts.find((a) => !a.acked && a.key === "nolink" && a.robot === r.id);
            if (open && open.level !== "crit") {
              open.level = "crit";
              open.text = `No mesh route to a gateway · ${Math.round(down)} s, ${doing}`;
            }
          }
        }
        if (m && r.link < RULES.linkWarn) W.alert(r, "warn", "link", `Mesh link degraded: ${m.mbps.toFixed(1)} Mb/s over ${m.hops.length} hop${m.hops.length > 1 ? "s" : ""}`);
        if (r.meshSince != null && W.t - r.meshSince > 5) r.flags.nolink = false;
        if (r.link > RULES.linkClear) r.flags.link = false;
      }

      if (flying && r.alt > 5) detect(r);
    }

    // A running scenario watches the same world everyone else does and
    // decides when its story is over (js/scenarios.js).
    GCS.scenarios?.tick();
    // Anything else that has to look at the world every step: a search
    // task deciding whether to put something in front of the operator.
    cueHeat();
    GCS.emit("tick");
  };

  let detSeq = 0;
  // Live detections by what they're of (a person's or a car's id).
  const detOf = new Map();
  // Something close enough to a camera becomes (or updates) a detection: the
  // people, and with the dev traffic flood on, every car. A detection only
  // moves while a camera sees it, and goes stale (20 s) once none does.
  const HALF_W = Math.tan((78 * D2R) / 2);
  function inFrame(r, p) {
    const g = (r.gimbal ?? -30) * D2R;
    const sh = Math.sin(r.hdg);
    const ch = Math.cos(r.hdg);
    const f = [sh * Math.cos(g), ch * Math.cos(g), Math.sin(g)];
    const rt = [ch, -sh, 0];
    const up = [rt[1] * f[2] - rt[2] * f[1], rt[2] * f[0] - rt[0] * f[2], rt[0] * f[1] - rt[1] * f[0]];
    const camZ = (r.gz ?? W.groundZ(r.x, r.y)) + Math.max(r.alt, 0.9);
    const v = [p.x - r.x, p.y - r.y, W.groundZ(p.x, p.y) + 0.9 - camZ];
    const d = v[0] * f[0] + v[1] * f[1] + v[2] * f[2];
    if (d <= 0.5) return false;
    const k = HALF_W / (r.zoom ?? 1);
    return Math.abs((v[0] * rt[0] + v[1] * rt[1]) / d) <= k && Math.abs((v[0] * up[0] + v[1] * up[1] + v[2] * up[2]) / d) <= k * 0.75;
  }
  // Found by heat, and no daylight look at it yet.
  // (Thermal can tell a child from an adult by size on a good view, but
  // never what they are wearing, and the description is mostly clothes.)
  const heatOnly = (d) => !!d.thermal && d.looks?.animal !== true && !d.looks?.clothes;
  W.heatOnly = heatOnly;
  // Thermal finds, daylight identifies. On a search with both kinds of
  // aircraft the thermal ones sweep their lanes fast, and a warm patch they
  // cannot make out goes to the nearest daylight aircraft on the same
  // search, which leaves its lane to look. The operator hears about it
  // once there is something to see rather than being asked to judge a
  // blob.
  function cueHeat() {
    // Only a patch that has stayed unidentified for a few seconds: most
    // of the time the thermal aircraft's own daylight camera settles it on
    // the next frame, and pulling another aircraft off its lane for that
    // is a lane not flown.
    for (const d of W.detections) d.heatSince = heatOnly(d) ? (d.heatSince ?? W.t) : null;
    for (const a of W.areas) {
      if (!a.searching || a.done) continue;
      const lookers = a.robots.map(W.robot).filter((r) => r && r.kind !== "ptz" && !r.thermal && r.controller == null);
      if (!lookers.length) continue;
      for (const d of W.detections) {
        if (!heatOnly(d) || W.t - d.t > 20 || (d.cuedAt != null && W.t - d.cuedAt < 45) || !W.inArea(a, d.x, d.y)) continue;
        const free = lookers.filter((r) => !r.cue && r.mode === "SURVEY").sort((p, q) => Math.hypot(p.x - d.x, p.y - d.y) - Math.hypot(q.x - d.x, q.y - d.y));
        if (!free.length) break;
        const r = free[0];
        r.cue = { det: d.id, until: W.t + 15 + Math.hypot(r.x - d.x, r.y - d.y) / 12 + 20 };
        d.cuedAt = W.t;
        d.cuedTo = r.id;
        const finder = W.robot(d.by);
        W.alert(r, "info", `cue-${d.id}`, `Heat source from ${finder ? finder.name : "thermal"} · ${r.name} sent to look`, { x: d.x, y: d.y });
      }
    }
  }
  // How big an animal is, as a camera would put it. Size is most of what
  // tells a hare from a moose from above, and all of what thermal has.
  W.notifyAllAnimals = false;
  const sizeWord = (p) => ((p.size ?? 1) < 0.7 ? "small" : (p.size ?? 1) < 1.9 ? "medium-sized" : "large");
  function detect(r) {
    // A thermal aircraft on a search that also has daylight aircraft flies
    // a sweep: fast, and only saying where something warm is. Saying what
    // it is belongs to the aircraft that gets sent to look. On a search
    // with nothing else to send, it does both jobs itself as before.
    const a = r.thermal && r.mode === "SURVEY" && r.area ? W.area(r.area) : null;
    r.sweep = !!a?.searching && a.robots.some((id) => {
      const o = W.robot(id);
      return o && o.kind !== "ptz" && !o.thermal && o.controller == null;
    });
    const range = r.kind === "ptz" ? 90 * r.zoom : 75;
    for (const p of W.people) seen(r, range, p, p.dog ? "Animal" : "Person");
    // Something the size of a ship on open water is seen from much further
    // off than a car in a street.
    for (const c of W.traffic) seen(r, c.vessel ? range * 6 : range, c, "Vehicle");
  }
  function seen(r, range, p, kind) {
    const d = Math.hypot(p.x - r.x, p.y - r.y);
    if (d > range) return;
    if (r.kind === "ptz" && Math.abs(angDiff(r.hdg, Math.atan2(p.x - r.x, p.y - r.y))) > 0.8 / r.zoom) return;
    // An aircraft only sees what its camera is pointed at. It used to
    // "detect" anybody within range in any direction, so marks on the map
    // kept moving with nothing looking at them. The frame is the same one
    // the camera view and the footprint on the map are drawn from.
    if (r.kind !== "ptz" && !inFrame(r, p)) return;
    // Near enough isn't seen: there has to be a clear line from the camera
    // to it, past the buildings and trees (it used to go by distance alone,
    // and "detected" people on the far side of a building).
    const camZ = (r.gz ?? W.groundZ(r.x, r.y)) + Math.max(r.alt, 0.9) + 0.25;
    const view = W.bodyView(r.x, r.y, camZ, p, kind);
    // Too little of them in view to call it anything. Below this the sim
    // reports nothing rather than guessing, which is the honest version of
    // what a detector does and the reason a search over woodland takes
    // several passes.
    //
    // A thermal camera needs far less. A third of a figure in dappled
    // shade is not much to go on by eye; one warm patch between cold
    // leaves is hard to miss. So an aircraft that has one reports on a
    // glimpse, and is surer that something is there.
    const byDay = view.clear >= 0.3 && !r.sweep;
    const byHeat = !!r.thermal && view.warm >= 0.1;
    if (!byDay && !byHeat) return;
    // Found by heat alone: the daylight camera on the same aircraft has
    // nothing to add yet.
    const th = !byDay;
    const q = th ? view.warm : view.clear;
    // What the detector would make of that much of a subject.
    const want = clamp((0.71 + R() * 0.25) * Math.max(byDay ? 0.5 + 0.5 * view.clear : 0, byHeat ? 0.78 + 0.22 * view.warm : 0), 0.3, 0.96);
    // And what it can say about them, which goes the other way. Thermal has
    // a fraction of the pixels and no colour: it never knows what they are
    // wearing, and it tells a child from an adult from a dog by size alone,
    // which takes most of the figure. Thermal finds; daylight identifies.
    // Daylight makes out the top first, then the legs, then what is on the
    // back and the head, each needing more of the figure than the last.
    const can = th ? { child: 0.75, animal: 0.75, clothes: 2, bottom: 2, extras: 2 } : { child: 0.45, animal: 0.5, clothes: 0.6, bottom: 0.65, extras: 0.75 };
    const person = !p.dog;
    let det = detOf.get(p.id);
    if (!det && W.t - (dismissed.get(p.id) ?? -1e9) < 60) return;
    if (!det) {
      det = {
        id: `D-${++detSeq}`,
        subject: p.id,
        ...(kind === "Person" ? { person: p.id } : kind === "Animal" ? { animal: p.id } : { car: p.id }),
        // What it is called on the map and in the alerts: a vessel is a
        // vehicle to the detector's logic, and not to anybody reading.
        kind: p.what ?? kind,
        // A large animal is its own matter (a moose, a bear): it is drawn
        // heavier and it is the only animal that speaks up by itself.
        big: kind === "Animal" && sizeWord(p) === "large",
        conf: want,
        by: r.id,
        // What the detector can make out about them, which is not the same
        // as what is true. Height class needs a fair look and colour needs a
        // better one; below that it reports nothing rather than guessing,
        // because a ground station that says "adult" about a child it half
        // saw is worse than one that says it cannot tell.
        looks: {
          child: q > can.child && person ? !!p.child : null,
          animal: q > can.animal ? !!p.dog : null,
          size: q > can.animal && p.dog ? sizeWord(p) : null,
          clothes: q > can.clothes && person ? p.clothes : null,
          bottom: q > can.bottom && person ? (p.legs ?? p.clothes) : null,
          pack: q > can.extras && person ? !!p.pack : null,
          hat: q > can.extras && person ? !!p.hat : null,
        },
        // How far out the fix is. A clear look puts it within a metre; a
        // figure half behind a tree is a guess, and the mark on the map
        // should sit where the guess is rather than pretending otherwise.
        x: p.x + rand(-1, 1) * (1 + (1 - q) * 4),
        y: p.y + rand(-1, 1) * (1 + (1 - q) * 4),
        t: W.t,
      };
      W.detections.push(det);
      detOf.set(p.id, det);
      // The app renders a snapshot (det.snap) from this camera, cropped to
      // the subject's bounding box.
      GCS.emit("detection", det);
      // Small and medium animals are marked on the map and say nothing: a
      // wood has a hare every hundred metres, and an operator told about
      // each one stops reading alerts. W.notifyAllAnimals turns them on.
      const quiet = kind === "Animal" && !det.big && !W.notifyAllAnimals;
      const al = quiet ? null : W.alert(r, "info", `det-${p.id}`, `${det.big ? "Large animal" : (p.what ?? kind)} detected (${Math.round(det.conf * 100)}%)`, { x: det.x, y: det.y });
      if (al) {
        al.det = det.id;
        al.snap = det.snap;
      }
    }
    // How fast they are actually going, from the track itself: it decides
    // how far they could have got once the camera loses them. Measured over
    // a couple of seconds rather than frame to frame, because the fix
    // wobbles and a wobble divided by a tenth of a second reads as running.
    det.va = det.va ?? { x: det.x, y: det.y, t: W.t };
    if (W.t - det.va.t > 2) {
      const v = Math.min(3, Math.hypot(det.x - det.va.x, det.y - det.va.y) / (W.t - det.va.t));
      det.v = det.v == null ? v : det.v + (v - det.v) * 0.4;
      det.va = { x: det.x, y: det.y, t: W.t };
    }
    // A tracker holding somebody in clear view closes on where they
    // actually are; one catching glimpses through branches does not.
    const lock = 0.08 + 0.42 * q;
    det.x += (p.x - det.x) * lock;
    det.y += (p.y - det.y) * lock;
    // Confidence follows the view: a subject walking under trees is held
    // less and less certainly rather than vanishing at full confidence.
    det.conf += (want - det.conf) * 0.08;
    det.sight = q;
    // A better look settles what an earlier one could not.
    det.looks = det.looks ?? { child: null, clothes: null };
    if (q > can.animal && det.looks.animal == null) det.looks.animal = !!p.dog;
    if (q > can.animal && p.dog && !det.looks.size) det.looks.size = sizeWord(p);
    if (q > can.child && det.looks.child == null && !p.dog) det.looks.child = !!p.child;
    if (q > can.clothes && !det.looks.clothes && !p.dog) det.looks.clothes = p.clothes;
    if (q > can.bottom && !det.looks.bottom && person) det.looks.bottom = p.legs ?? p.clothes;
    if (q > can.extras && det.looks.pack == null && person) det.looks.pack = !!p.pack;
    if (q > can.extras && det.looks.hat == null && person) det.looks.hat = !!p.hat;
    det.thermal = th;
    det.t = W.t;
    det.by = r.id;
  }

  // Hand control of a robot to someone, or back to autonomy.
  // Just the camera of a drone: it keeps flying whatever it was doing.
  // Having the camera doesn't stop it: the robot keeps aiming it as it was
  // (a PTZ scanning or on its task, a drone on its orbit or follow) until
  // you actually move it. Then it's held where you put it, until you hand
  // it back (W.freeCamera) or let go.
  W.takeCamera = function (r, who) {
    r.camCtl = who;
    r.camHeld = false;
    r.zoom = r.zoom ?? 1;
  };
  W.holdCamera = (r) => r.camCtl && (r.camHeld = true);
  W.freeCamera = (r) => (r.camHeld = false);
  W.releaseCamera = function (r) {
    r.camCtl = null;
    r.camHeld = false;
    if (r.kind === "mu") r.zoom = 1;
  };
  W.takeControl = function (r, who) {
    r.camCtl = null;
    r.controller = who;
    r.look = null;
    if (r.kind === "ptz") {
      r.mode = "MANUAL";
      return;
    }
    r.mode = "MANUAL";
    r.hold = { x: r.x, y: r.y, alt: r.alt };
  };
  W.release = function (r) {
    r.controller = null;
    if (r.kind === "ptz") {
      r.mode = "SCAN";
      r.scanBase = r.hdg;
      return;
    }
    r.vx *= 0.3;
    r.vy *= 0.3;
    if (r.area) {
      // Back to the command: it decides what this robot does next.
      r.role = "ready";
      r.mode = r.alt < 0.2 ? "LANDED" : "LOITER";
      r.hold = { x: r.x, y: r.y, alt: Math.max(r.alt, 3) };
      return;
    }
    if (r.alt < 0.2) {
      r.mode = "LANDED";
      r.task = "Landed";
    } else {
      r.mode = "LOITER";
      r.hold = { x: r.x, y: r.y, alt: Math.max(r.alt, 3) };
      r.task = "Holding · released";
    }
  };

  // Seed: one task of each kind.
  // A point watch on the ferry terminal, already running. mu-3 is on
  // station and low, mu-6 is charged on the pad, the harbour camera points
  // at it.
  {
    const ferry = { type: "point", ...PLACES.ferry };
    const a = W.addArea({ kind: "watch", geom: ferry, robots: [], name: "Ferry watch" });
    for (const id of ["sim/mu-3", "sim/mu-6", "sim/cam-harbour"]) W.assign(W.robot(id), a);
    a.created = -60;
    station(W.robot("sim/mu-3"), a);
  }
  // A closed patrol round the glacis, flown by mu-2 with the mast camera
  // following it; it stays until an operator removes it.
  {
    const perimeter = { type: "line", closed: true, pts: PLACES.perimeter };
    const a = W.addArea({ kind: "patrol", geom: perimeter, robots: [], name: "Citadel perimeter" });
    for (const id of ["sim/mu-2", "sim/cam-mast"]) W.assign(W.robot(id), a);
    a.created = -120;
    station(W.robot("sim/mu-2"), a);
  }
  // An area survey of the Common's north fields, a third done: it removes
  // itself when mu-1 finishes the last lane (a few minutes in).
  {
    const fields = { type: "area", pts: PLACES.common };
    const a = W.addArea({ kind: "survey", geom: fields, robots: [], name: "Common N" });
    W.assign(W.robot("sim/mu-1"), a);
    a.created = -90;
    a.laneIdx = 2;
    const mu1 = W.robot("sim/mu-1");
    [mu1.x, mu1.y] = a.lanes[1];
    mu1.gz = W.groundZ(mu1.x, mu1.y);
    station(mu1, a);
  }
  // Following a moving object: mu-4 escorts the convoy.
  {
    const a = W.addArea({ kind: "follow", geom: { type: "object", ref: "convoy" }, robots: [], name: "Convoy escort" });
    W.assign(W.robot("sim/mu-4"), a);
    a.created = -60;
    station(W.robot("sim/mu-4"), a);
  }

  // ---- The snow world ----------------------------------------------------------
  //
  // Everything above built the town's fleet and its day. Here that is put
  // away and the country one set out: four Tau on the pad, a mast at the
  // command post for the radio, a ground team on the trail, animals in the
  // stands, and nobody lost until a scenario says so.
  W.snow = SNOW;
  if (SNOW) {
    for (const a of [...W.areas]) W.removeArea(a);
    W.cars.length = 0;
    W.people.length = 0;
    // Tau: the larger aircraft. An hour in the air, and room for two
    // gimbals, so each carries the thermal camera beside the daylight one.
    const keep = W.robots.filter((r) => r.kind !== "ptz").slice(0, 4);
    const mast = W.robots.find((r) => r.id.endsWith("cam-mast"));
    W.robots.length = 0;
    keep.forEach((r, i) => {
      r.id = r.name = `${W.NS}/tau-${i + 1}`;
      Object.assign(r, { x: W.home.x - 9 + i * 6, y: W.home.y - 4, alt: 0, vx: 0, vy: 0, vz: 0, mode: "LANDED", task: "Landed · ready", battery: 100 - i * 2, drain: 100 / 3600, thermal: true, ndvi: false, controller: null, hand: null, mission: null, route: null, target: null, orbit: null, track: null, area: null, role: null, gimbal: -35, flags: r.flags ?? {} });
      r.hold = { x: r.x, y: r.y, alt: 0 };
      r.gz = W.groundZ(r.x, r.y);
      r.airframe = "tau";
      W.robots.push(r);
    });
    // Four Mu beside them: the small aircraft. Daylight camera only, about
    // half an hour in the air, and several of them where there is one Tau.
    // They are what you send when one thing to watch becomes two.
    for (let i = 0; i < 4; i++) robot(`mu-${i + 1}`, { mode: "LANDED", task: "Landed · ready", x: W.home.x - 9 + i * 6, y: W.home.y + 5, alt: 0, battery: 100 - i, gimbal: -35 });
    if (mast) {
      Object.assign(mast, { x: W.home.x + 14, y: W.home.y + 12, alt: 10, task: "Mast camera · command post", area: null, role: null });
      mast.id = mast.name = `${W.NS}/cam-post`;
      mast.gz = W.groundZ(mast.x, mast.y);
      W.robots.push(mast);
    }
    // The ground team walks the trail.
    const trailWalk = measured(W.roads[0].pts.slice(3, 8));
    W.tak.forEach((p, i) => Object.assign(p, { id: `SAR-${i + 1}`, walk: trailWalk, s: 60 + i * 5 }));
    // A sentry where the trail comes into camp from the east, on a short beat.
    W.tak.push({ id: "SENTRY-1", role: "", roleName: "Sentry", walk: measured([[84, -66], [112, -82]]), s: 8, x: 0, y: 0, hdg: 0, dir: 1, speed: 0.6, color: "#3ee0e0" });
    for (const p of W.tak) stepTak(p, 0);

    const stand = (name) => W.ground.find((g) => g.name === name)?.pts.map((q) => [q[0], q[1]]);
    const roamIn = (a, b, pace, sd) => ({ parks: [stand(a), stand(b)], at: 0, pace, goal: null, crossing: false, next: 200 + (sd % 240), seed: sd });
    const at = (name, dx = 0, dy = 0) => {
      const pts = stand(name);
      return { x: pts.reduce((n, q) => n + q[0], 0) / pts.length + dx, y: pts.reduce((n, q) => n + q[1], 0) / pts.length + dy };
    };
    // Animals, by size: what else is warm out here. size is against a dog.
    const animal = (id, kind, size, coat, where, to, pace, sd, extra = {}) => W.people.push({ id, dog: true, animal: kind, size, clothes: coat, hdg: 0, ...at(where, extra.dx ?? 0, extra.dy ?? 0), roam: roamIn(where, to, pace, sd), ...extra });
    animal("hare-1", "hare", 0.45, [236, 236, 232], "South woods", "North woods", 1.4, 311);
    animal("hare-2", "hare", 0.45, [232, 232, 228], "East woods", "Creek woods", 1.3, 977);
    animal("fox-1", "fox", 0.8, [196, 96, 40], "Burn woods", "East woods", 1.1, 5501);
    animal("deer-1", "deer", 1.7, [142, 104, 70], "North woods", "Creek woods", 0.8, 1213);
    W.people.push({ id: "deer-2", dog: true, animal: "deer", size: 1.6, clothes: [150, 112, 78], hdg: 0, ...at("North woods", 3, 2), with: "deer-1", gap: 4, side: 2.5 });
    W.people.push({ id: "deer-3", dog: true, animal: "deer", size: 1.3, clothes: [158, 120, 86], hdg: 0, ...at("North woods", -3, 3), with: "deer-1", gap: 7, side: -2 });
    animal("moose-1", "moose", 2.7, [74, 54, 40], "Ridge woods", "South woods", 0.5, 8089);
    for (const p of W.people) stepWalker(p, 0);
    W.setAlertProfile?.("close");
  }

  W.dist = dist;
  W.KIND_NAME = KIND_NAME;
})();
