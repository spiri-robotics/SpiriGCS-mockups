// A second world: snow and conifers, nothing built. Chosen with ?world=snow.
//
// It is made here rather than drawn from a map: rolling ground, stands of
// spruce with open snow between them, one trail. It takes the place of the
// Halifax data (GCS.citadel) in the same shape, so the simulator, the map and
// the camera read it without knowing the difference. Everything about it is
// invented; it is somewhere to show a search over country with no streets.
(function () {
  // The address says which world (?world=snow or ?world=town); failing
  // that, whichever was last chosen from the palette on this browser.
  let want = new URLSearchParams(location.search).get("world");
  if (!want) {
    try {
      want = localStorage.getItem("gcs-world");
    } catch {
      want = null;
    }
  }
  if (want !== "snow") return;
  GCS.worldId = "snow";

  // The same extent as the town, so the pad, the views and the limits hold.
  const B = { x0: -850, x1: 950, y0: -650, y1: 650 };
  let seed = 20261217;
  const R = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  // Ground: a few long swells and a ridge to the north-west, up to about
  // 30 m, flat round the pad. Stored like the hill is: a grid of bytes.
  const cell = 10;
  const nx = Math.round((B.x1 - B.x0) / cell) + 1;
  const ny = Math.round((B.y1 - B.y0) / cell) + 1;
  const scale = 0.25;
  const height = (x, y) => {
    const swell = 7 * Math.sin(x / 210 + 0.6) * Math.cos(y / 170 - 0.4) + 5 * Math.sin((x + y) / 130) + 3 * Math.cos((x - 2 * y) / 95);
    const ridge = 16 * Math.exp(-(((x + 520) / 260) ** 2 + ((y - 380) / 200) ** 2));
    const pad = 1 - Math.exp(-(((x - 45) / 120) ** 2 + ((y + 15) / 120) ** 2));
    return Math.max(0, (swell + 15) * pad * 0.9 + ridge * pad);
  };
  const bytes = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) bytes[j * nx + i] = Math.min(255, Math.round(height(B.x0 + i * cell, B.y0 + j * cell) / scale));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const zAt = (i, j) => bytes[Math.min(ny - 1, j) * nx + Math.min(nx - 1, i)] * scale;

  // The same ground as triangles, coarser, for drawing.
  const step = 3;
  const tris = [];
  for (let j = 0; j + step < ny; j += step) {
    for (let i = 0; i + step < nx; i += step) {
      const x0 = B.x0 + i * cell;
      const y0 = B.y0 + j * cell;
      const x1 = x0 + step * cell;
      const y1 = y0 + step * cell;
      const a = [x0, y0, zAt(i, j)];
      const b = [x1, y0, zAt(i + step, j)];
      const c = [x1, y1, zAt(i + step, j + step)];
      const d = [x0, y1, zAt(i, j + step)];
      tris.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }

  // Stands of spruce: named blobs of forest, which is also what a search is
  // planned over. Open snow in between.
  const blob = (cx, cy, rx, ry, n = 14, wob = 0.22) =>
    Array.from({ length: n }, (_, i) => {
      const a = (i / n) * 2 * Math.PI;
      const k = 1 + wob * Math.sin(a * 3 + cx) + wob * 0.6 * Math.cos(a * 5 + cy);
      return [Math.round((cx + Math.cos(a) * rx * k) * 10) / 10, Math.round((cy + Math.sin(a) * ry * k) * 10) / 10];
    });
  const STANDS = [
    ["North woods", -330, 330, 250, 190],
    ["Ridge woods", -640, 40, 150, 230],
    ["Creek woods", 30, 420, 190, 150],
    ["East woods", 520, 250, 230, 200],
    ["South woods", -260, -390, 270, 170],
    ["Burn woods", 430, -330, 260, 190],
  ];
  const inPoly = (pts, x, y) => {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const ground = STANDS.map(([name, cx, cy, rx, ry]) => ({ kind: "wood", name, pts: blob(cx, cy, rx, ry) }));
  // A frozen pond in the open, for something on the map that is not a tree.
  ground.push({ kind: "water", name: "Frozen pond", pts: blob(180, -60, 70, 45, 12, 0.15) });

  // Spruce: tall and narrow, thick in the stands and a scatter outside.
  const trees = [];
  const spruce = (x, y) => {
    const h = 9 + R() * 9;
    trees.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(h * 10) / 10, Math.round((1.6 + h * 0.11) * 10) / 10]);
  };
  for (const g of ground.filter((q) => q.kind === "wood")) {
    const xs = g.pts.map((q) => q[0]);
    const ys = g.pts.map((q) => q[1]);
    const area = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
    for (let n = 0; n < area / 260; n++) {
      const x = Math.min(...xs) + R() * (Math.max(...xs) - Math.min(...xs));
      const y = Math.min(...ys) + R() * (Math.max(...ys) - Math.min(...ys));
      if (inPoly(g.pts, x, y) && x > B.x0 + 10 && x < B.x1 - 10 && y > B.y0 + 10 && y < B.y1 - 10) spruce(x, y);
    }
  }
  for (let n = 0; n < 260; n++) {
    const x = B.x0 + 20 + R() * (B.x1 - B.x0 - 40);
    const y = B.y0 + 20 + R() * (B.y1 - B.y0 - 40);
    // Not on the pad, and not on the pond.
    if (Math.hypot(x - 45, y + 15) > 70 && !inPoly(ground[ground.length - 1].pts, x, y)) spruce(x, y);
  }

  // One trail in from the south-east to the pad and on to the north-west.
  const trail = [[940, -560], [700, -420], [470, -180], [250, -150], [60, -40], [-120, 90], [-300, 120], [-470, 200], [-700, 330], [-845, 420]];

  // The camp at the command post: what a small winter position has on the
  // ground. Low boxes, as the town's buildings are, so the map, the camera
  // view, sight lines and the radio all treat them as they treat a house.
  // tone: 0 heated tent, 1 vehicle, 2 generator, 3 cold stores and fuel.
  const box = (name, cx, cy, len, wid, h, tone, deg = 0) => {
    const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [cx + (u * len * c) / 2 - (v * wid * s) / 2, cy + (u * len * s) / 2 + (v * wid * c) / 2]);
    return { name, pts, h, tone };
  };
  const camp = [
    box("Command post tent", 72, 10, 9, 6, 2.6, 0, 15),
    box("Sleeping tent", 92, -2, 5, 5, 2.2, 0, 15),
    box("Sleeping tent", 99, 6, 5, 5, 2.2, 0, 15),
    box("Warming tent", 86, 18, 5, 5, 2.2, 0, 15),
    // Parked nose to tail beside the trail, clear of the pad.
    box("Truck", 88, -47, 7.5, 2.6, 2.9, 1, -30),
    box("Truck", 99, -53.5, 7.5, 2.6, 2.9, 1, -30),
    box("Tracked carrier", 76, -40, 6.9, 2.1, 2.4, 1, -30),
    // Noise and fuel downwind of where people sleep.
    box("Generator", 108, 24, 2.2, 1.2, 1.3, 2, 15),
    box("Fuel point", 118, 32, 4, 2.5, 1, 3, 15),
    box("Stores", 60, 26, 6.1, 2.4, 2.6, 3, 15),
    box("Aircraft charging and spares", 30, -2, 4, 3, 2.2, 3, 15),
  ];

  GCS.citadel = {
    // Nowhere in particular, well north. The satellite layer has nothing to
    // do with this place and is not offered here.
    origin: [-110.9, 50.27],
    bounds: B,
    hill: { grid: { x0: B.x0, y0: B.y0, cell, nx, ny, scale, data: btoa(bin) }, tris: { grass: tris } },
    ground,
    buildings: camp,
    roads: [{ cls: "service", w: 5, name: "Range trail", car: false, pts: trail }],
    trees,
    coast: [],
    convoy: trail,
  };
})();
