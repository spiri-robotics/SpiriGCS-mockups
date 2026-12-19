// A robot's camera view: the mock world as a three.js scene (Z up, world
// metres, same frame as world.js), drawn from the robot's camera, with a 2D
// HUD on a canvas over it: instruments and augmented-reality markers for
// everything the GCS knows about. Stands in for the robot's real video plus
// client-drawn overlays (SpiriCamera HudWidgets).
//
// One scene is shared by every renderer: the remote view, the peek window and
// the thumbnails each have their own WebGLRenderer.

(function () {
  const { D2R, clamp, hex, wrap360, fmtDist } = GCS.util;
  const W = GCS.world;
  const T = window.THREE;
  const HFOV = 78 * D2R;
  const NEAR = 0.6;

  const hfovOf = (r) => 2 * Math.atan(Math.tan(HFOV / 2) / (r.zoom ?? 1));

  // ---- Camera maths (shared with the HUD and the map's footprints) --------

  function makeCam(r, w, h) {
    const hd = r.hdg;
    const p = clamp(r.gimbal, -89, 30) * D2R;
    const sh = Math.sin(hd);
    const ch = Math.cos(hd);
    const sp = Math.sin(p);
    const cp = Math.cos(p);
    return {
      px: r.x,
      py: r.y,
      pz: (r.gz ?? W.groundZ(r.x, r.y)) + Math.max(r.alt, 0.9) + 0.25,
      f: [sh * cp, ch * cp, sp],
      r: [ch, -sh, 0],
      u: [-sh * sp, -ch * sp, cp],
      pitch: p,
      fpx: w / 2 / Math.tan(hfovOf(r) / 2),
      w,
      h,
    };
  }

  function toCam(c, x, y, z) {
    const dx = x - c.px;
    const dy = y - c.py;
    const dz = z - c.pz;
    return [
      dx * c.r[0] + dy * c.r[1] + dz * c.r[2],
      dx * c.u[0] + dy * c.u[1] + dz * c.u[2],
      dx * c.f[0] + dy * c.f[1] + dz * c.f[2],
    ];
  }
  const proj = (c, v) => [c.w / 2 + (c.fpx * v[0]) / v[2], c.h / 2 - (c.fpx * v[1]) / v[2]];

  // The point on the ground along a camera ray through (tx, ty), each -1..1
  // across a 4:3 picture, or null if it doesn't come down within range.
  function groundRay(r, tx = 0, ty = 0, maxRange = Infinity) {
    const c = makeCam(r, 4, 3);
    const k = Math.tan(hfovOf(r) / 2);
    const d = [0, 1, 2].map((i) => c.f[i] + c.r[i] * k * tx + c.u[i] * k * 0.75 * ty);
    const n = Math.hypot(...d);
    return castRay(c.px, c.py, c.pz, d[0] / n, d[1] / n, d[2] / n, Math.min(maxRange, 5000));
  }

  // Where a ray (unit direction) first meets the ground: the flat town at
  // z = 0, or the hill, marched through its box in 1.5 m steps and refined.
  function castRay(px, py, pz, dx, dy, dz, maxRange) {
    const at = (t) => ({ x: px + dx * t, y: py + dy * t, z: pz + dz * t, range: t });
    const tFlat = dz < -1e-4 ? -pz / dz : Infinity;
    const B = W.hillBox;
    let t0 = 0;
    let t1 = Math.min(tFlat, maxRange);
    for (const [p, d, lo, hi] of [
      [px, dx, B.x0, B.x1],
      [py, dy, B.y0, B.y1],
      [pz, dz, 0, B.z1],
    ]) {
      if (Math.abs(d) < 1e-9) {
        if (p < lo || p > hi) t1 = -1;
        continue;
      }
      const a = (lo - p) / d;
      const b = (hi - p) / d;
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
    }
    if (t0 < t1) {
      const above = (t) => {
        const q = at(t);
        return q.z > W.groundZ(q.x, q.y);
      };
      let prev = t0;
      for (let t = t0; t <= t1 + 1.5; t += 1.5) {
        const tt = Math.min(t, t1);
        if (!above(tt)) {
          let lo = prev;
          let hi = tt;
          for (let i = 0; i < 8; i++) {
            const mid = (lo + hi) / 2;
            if (above(mid)) lo = mid;
            else hi = mid;
          }
          return at(hi);
        }
        prev = tt;
      }
    }
    return tFlat <= maxRange ? at(tFlat) : null;
  }

  // What a fixed camera can actually see of the ground: a fan across its
  // field of view, from where the bottom of the picture meets the ground out
  // to `far`, each ray cut short where the hill or a building as tall as the
  // camera gets in the way (it sees over lower roofs). So a camera on a pole
  // among buildings gets a ragged fan down the streets, not a clean wedge
  // through the walls. Building heights come from W.roofZ when the world
  // has it (the roof grid added with flying over buildings); without it only
  // the hill blocks.
  function viewshed(r, far) {
    const half = hfovOf(r) / 2;
    const vhalf = Math.atan(Math.tan(half) * 0.75);
    const down = -clamp(r.gimbal, -89, 30) * D2R; // radians below level
    const gz = r.gz ?? W.groundZ(r.x, r.y);
    const camZ = gz + r.alt;
    const lower = down + vhalf;
    const upper = down - vhalf;
    const near = lower > 0.02 ? Math.min(far, r.alt / Math.tan(lower)) : far;
    const reach = upper > 0.02 ? Math.min(far, r.alt / Math.tan(upper)) : far;
    const N = 28;
    const STEP = 4;
    const nearPts = [];
    const farPts = [];
    for (let i = 0; i <= N; i++) {
      const az = r.hdg - half + (2 * half * i) / N;
      const sx = Math.sin(az);
      const sy = Math.cos(az);
      let end = near;
      let maxSlope = -Infinity;
      for (let d = Math.max(STEP, near); d <= reach; d += STEP) {
        const x = r.x + sx * d;
        const y = r.y + sy * d;
        const g = W.groundZ(x, y);
        const roof = W.roofZ ? W.roofZ(x, y) : 0;
        // A wall as tall as the camera stops the ray.
        if (roof > g && roof >= camZ - 1) break;
        // The ground here is seen only if nothing nearer rises above the
        // line to it (the hill's own slopes, mostly).
        const slope = (g - camZ) / d;
        if (slope >= maxSlope - 0.01) end = d;
        maxSlope = Math.max(maxSlope, (Math.max(g, roof) - camZ) / d);
      }
      nearPts.push([r.x + sx * near, r.y + sy * near]);
      farPts.push([r.x + sx * Math.max(end, near), r.y + sy * Math.max(end, near)]);
    }
    return nearPts.concat(farPts.reverse());
  }

  // The camera's footprint on the ground, as four points, with rays that
  // miss clamped `far` metres out.
  function footprint(r, far = r.kind === "ptz" ? 120 * (r.zoom ?? 1) : 260) {
    if (r.kind === "ptz") return viewshed(r, far);
    const c = makeCam(r, 4, 3);
    const k = Math.tan(hfovOf(r) / 2);
    return [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([tx, ty]) => {
      const g = groundRay(r, tx, ty, far * 1.5);
      if (g && Math.hypot(g.x - r.x, g.y - r.y) <= far) return [g.x, g.y];
      const dx = c.f[0] + c.r[0] * k * tx;
      const dy = c.f[1] + c.r[1] * k * tx;
      const n = Math.hypot(dx, dy) || 1;
      return [r.x + (dx / n) * far, r.y + (dy / n) * far];
    });
  }

  // ---- The scene -----------------------------------------------------------

  const DAY = {
    sky: 0x86a6c4,
    skyTop: 0x4f78a3,
    haze: 0xc3cfd8,
    ground: 0x8e8d84, // town: pavement, yards, lots
    park: 0x55803c,
    cemetery: 0x5c7a42,
    wood: 0x37562c,
    pitch: 0x6d9440,
    lot: 0x76756e,
    water: 0x2d5f78,
    pier: 0x8a7a66,
    road: 0x3a3d42,
    pad: 0x9a9a95,
    // The hill (Gazebo model surfaces).
    grass: 0x5c8a3c,
    gravel: 0xb8ab8e,
    path: 0xb9b5ad,
    wall: 0xa89f8f,
  };
  // Snow: everything on the ground is white or near it, the trail a little
  // packed, the pond ice. Overcast, so the light is flat and the sky pale.
  const SNOW = GCS.worldId === "snow";
  if (SNOW) Object.assign(DAY, { sky: 0xc9d3dc, skyTop: 0x9fb0c0, haze: 0xdfe5ea, ground: 0xf1f4f7, wood: 0xe6ecef, grass: 0xf1f4f7, water: 0xb9d3e0, road: 0xdde2e6, pad: 0x8f979d, park: 0xf1f4f7 });
  // Asphalt is nearly the darkest thing on the ground and concrete nearly the
  // lightest; everything used to sit in the same muddy band of midtones, which
  // is not what a camera sees in daylight.
  // In the snow world the only structures are the camp's, and the tone says
  // what each is: heated tent, vehicle, generator, cold stores.
  const WALLS = SNOW ? [0x6f7558, 0x4b5443, 0x9a8f4a, 0x80878c] : [0xcfc8bb, 0xa3a7ad, 0xd2c09e, 0x8a7f74];
  const ROOFS = SNOW ? [0x868c6c, 0x414a3b, 0x8a8042, 0x6f767b] : [0x4a4845, 0x3f4348, 0x5c4f44, 0x37332f];

  const scene = new T.Scene();
  // Daylight from the air has strong light and shade. A fill light as strong
  // as the sun lights every face the same and the picture goes flat, and haze
  // from 150 m greys everything past the next block, so the sun carries it and
  // the haze starts further out.
  scene.fog = new T.Fog(DAY.haze, 400, 1800);
  // Over snow the light coming back up off the ground is white, not the
  // green-brown of a town, and the sun is behind cloud.
  const hemi = SNOW ? new T.HemisphereLight(0xeef3f8, 0xd5dde6, 1.25) : new T.HemisphereLight(0xe6eef5, 0x4a5236, 0.75);
  scene.add(hemi);
  const sun = SNOW ? new T.DirectionalLight(0xf6f8ff, 2.1) : new T.DirectionalLight(0xfff2dd, 3.1);
  sun.position.set(300, 400, 600);
  scene.add(sun);

  // Sky dome: a gradient that follows the camera.
  const sky = new T.Mesh(
    new T.SphereGeometry(2500, 24, 12),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: { top: { value: new T.Color(DAY.skyTop) }, horizon: { value: new T.Color(DAY.haze) }, ir: { value: 0 }, irTop: { value: new T.Color(0) }, irHor: { value: new T.Color(0) } },
      vertexShader: "varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader:
        "uniform vec3 top; uniform vec3 horizon; uniform vec3 irTop; uniform vec3 irHor; uniform float ir; varying vec3 vDir; void main(){ float h = clamp(vDir.z * 2.5, 0.0, 1.0); vec3 c = mix(horizon, top, h); gl_FragColor = vec4(mix(c, mix(irHor, irTop, h), ir), 1.0); }",
    }),
  );
  sky.renderOrder = -100;
  scene.add(sky);

  // Ground: flat layers painted in order, no depth writes, so they never
  // fight; everything standing up is drawn over them with depth.
  // ---- Thermal -------------------------------------------------------
  //
  // The infrared view used to be the daylight picture with the colour taken
  // out and the people painted white. That is a black-and-white photograph,
  // not a thermal image: sunlit grass stayed bright, a dark roof stayed
  // dark, and shade and shadow carried over. What a thermal camera shows is
  // how warm things are, which is a different picture: water and foliage
  // cold, asphalt and dark roofs warm from the sun, engines and bodies hot,
  // and the sky colder than anything.
  //
  // So every surface carries how warm it looks (0 cold, 1 hot), and the
  // thermal view paints from that through a palette instead of filtering
  // the daylight one. Daytime figures; these are appearances for a mockup,
  // not radiometry.
  const HEAT = {
    ground: 0.55, park: 0.36, cemetery: 0.37, wood: 0.3, pitch: 0.36, lot: 0.56, water: 0.1, pier: 0.5, road: 0.6, pad: 0.6,
    grass: 0.36, gravel: 0.52, path: 0.56, wall: 0.5,
  };
  // Snow is the coldest thing a thermal camera sees: a body on it is the
  // whole picture, which is why this is the country thermal is carried for.
  if (SNOW) Object.assign(HEAT, { ground: 0.08, wood: 0.1, grass: 0.08, water: 0.05, road: 0.1, pad: 0.3, park: 0.08 });
  // By the building's tone: dark roofs soak up the sun and are among the
  // warmest things in a town; walls sit near the middle.
  // In the snow: a heated tent leaks warmth, an engine run this morning is
  // still warm, a running generator is the hottest thing in camp, and the
  // stores are as cold as the ground.
  const WALL_HEAT = SNOW ? [0.42, 0.5, 0.92, 0.12] : [0.5, 0.47, 0.52, 0.45];
  const ROOF_HEAT = SNOW ? [0.55, 0.62, 0.97, 0.12] : [0.7, 0.74, 0.66, 0.78];
  const IRON = [
    [0.0, 0, 0, 12], [0.18, 40, 0, 110], [0.38, 140, 10, 150], [0.58, 225, 70, 40], [0.78, 255, 170, 0], [0.92, 255, 235, 110], [1.0, 255, 255, 255],
  ];
  const IR_PALETTES = {
    white: { name: "WHITE HOT", at: (h) => [h, h, h] },
    black: { name: "BLACK HOT", at: (h) => [1 - h, 1 - h, 1 - h] },
    iron: {
      name: "IRONBOW",
      at: (h) => {
        let i = 1;
        while (i < IRON.length - 1 && IRON[i][0] < h) i++;
        const [a, b] = [IRON[i - 1], IRON[i]];
        const f = (h - a[0]) / (b[0] - a[0] || 1);
        return [1, 2, 3].map((k) => (a[k] + (b[k] - a[k]) * f) / 255);
      },
    },
  };
  // Spreads the middle of the scale, where the ground and the buildings
  // all sit, so they come apart on screen.
  const tone = (h) => {
    const x = Math.min(1, Math.max(0, h));
    return x * x * (3 - 2 * x) * 0.6 + x * 0.4;
  };
  // ---- Plant health ----------------------------------------------------
  //
  // The same idea with a different question. A multispectral camera sees
  // near-infrared, which healthy leaves reflect strongly and stressed ones
  // do not, and NDVI is the index made from that: near zero for pavement,
  // water and bare soil, high for dense healthy growth. So every surface
  // also carries how green it reads (-0.1 to 0.9), and the plant-health
  // view paints from that: grey for what is not a plant, then red through
  // yellow to deep green.
  const VEG = {
    ground: 0.08, park: 0.68, cemetery: 0.62, wood: 0.78, pitch: 0.52, lot: 0.04, water: -0.05, pier: 0.03, road: 0.03, pad: 0.03,
    grass: 0.66, gravel: 0.07, path: 0.06, wall: 0.04,
  };
  const NDVI_RAMP = [
    [0.12, 150, 30, 30], [0.3, 215, 60, 40], [0.45, 245, 160, 60], [0.58, 240, 225, 110], [0.7, 150, 205, 95], [0.8, 60, 160, 70], [0.9, 15, 105, 50],
  ];
  const ndviRGB = (v) => {
    // Not vegetation: a flat grey, a little lighter for brighter ground,
    // so the town reads as "nothing to say here" and the parks stand out.
    if (v < 0.12) return v < 0 ? [0.1, 0.13, 0.2] : [0.3 + v, 0.3 + v, 0.31 + v];
    let i = 1;
    while (i < NDVI_RAMP.length - 1 && NDVI_RAMP[i][0] < v) i++;
    const [a, b] = [NDVI_RAMP[i - 1], NDVI_RAMP[i]];
    const f = Math.min(1, Math.max(0, (v - a[0]) / (b[0] - a[0] || 1)));
    return [1, 2, 3].map((k) => (a[k] + (b[k] - a[k]) * f) / 255);
  };
  const palColor = (pal, h, out = new T.Color()) => {
    const [r, g, b] = pal === "ndvi" ? ndviRGB(h) : IR_PALETTES[pal].at(tone(h));
    return out.setRGB(r, g, b, T.SRGBColorSpace);
  };
  const therm = []; // plain materials: what colour by day, how warm
  const thermGeo = []; // vertex-coloured meshes: a heat per vertex
  const thermHide = []; // things with no business in a thermal picture
  const lambert = (color, o = {}) => {
    const { heat = 0.5, veg = 0.04, ...rest } = o;
    const m = new T.MeshLambertMaterial({ color, ...rest });
    if (!rest.vertexColors) therm.push({ m, heat, veg, day: m.color.clone() });
    return m;
  };
  const flat = (color, order, heat, veg) => {
    const m = lambert(color, { depthWrite: false, heat, veg });
    return [m, order];
  };
  {
    const [m, o] = flat(DAY.ground, -50, HEAT.ground, VEG.ground);
    const base = new T.Mesh(new T.PlaneGeometry(8000, 8000), m);
    base.renderOrder = o;
    scene.add(base);
  }
  // Polygons triangulated into one geometry: [x, y] rings at height z.
  function polys(list, z = 0) {
    const pos = [];
    for (const pts of list) {
      const tris = T.ShapeUtils.triangulateShape(
        pts.map(([x, y]) => new T.Vector2(x, y)),
        [],
      );
      for (const t of tris) for (const i of t) pos.push(pts[i][0], pts[i][1], z);
    }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return g;
  }
  // The town's flat ground, one mesh per kind, painted in the world's order.
  {
    const kinds = [];
    const byKind = new Map();
    for (const g of W.ground) {
      if (g.z != null) continue;
      if (!byKind.has(g.kind)) (byKind.set(g.kind, []), kinds.push(g.kind));
      byKind.get(g.kind).push(g.pts);
    }
    kinds.forEach((k, i) => {
      const [m, o] = flat(DAY[k] ?? DAY.ground, -40 + i * 0.1, HEAT[k] ?? HEAT.ground, VEG[k] ?? VEG.ground);
      m.side = T.DoubleSide;
      const mesh = new T.Mesh(polys(byKind.get(k)), m);
      mesh.renderOrder = o;
      scene.add(mesh);
    });
  }
  // The hill: the Gazebo model's ground surfaces as low-poly terrain, each
  // triangle shaded flat, with a little variation in the grass.
  {
    const pos = [];
    const col = [];
    const heat = [];
    const veg = [];
    const c = new T.Color();
    let n = 0;
    for (const [kind, v] of Object.entries(W.hill)) {
      for (let i = 0; i < v.length; i += 9) {
        c.setHex(DAY[kind]);
        const vary = kind === "grass" ? ((n++ * 7919) % 13) / 13 * 0.03 - 0.015 : 0;
        if (vary) c.offsetHSL(0, 0, vary);
        for (let j = 0; j < 9; j += 3) {
          pos.push(v[i + j], v[i + j + 1], v[i + j + 2]);
          col.push(c.r, c.g, c.b);
          heat.push((HEAT[kind] ?? 0.5) + vary);
          veg.push((VEG[kind] ?? 0.04) + (kind === "grass" ? vary * 6 : 0));
        }
      }
    }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new T.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    thermGeo.push({ g, day: g.getAttribute("color"), heat, veg, ir: {} });
    scene.add(new T.Mesh(g, lambert(0xffffff, { vertexColors: true, side: T.DoubleSide, flatShading: true })));
  }
  // Flat things up on the hill (the landing pad on the parade square).
  for (const g of W.ground) {
    if (g.z == null) continue;
    const m = lambert(DAY[g.kind], { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, heat: HEAT[g.kind], veg: VEG[g.kind] });
    scene.add(new T.Mesh(polys([g.pts], g.z + 0.02), m));
  }
  {
    const grid = new T.GridHelper(4000, 160, 0xffffff, 0xffffff);
    grid.rotation.x = Math.PI / 2;
    grid.material.transparent = true;
    grid.material.opacity = 0.05;
    grid.material.depthWrite = false;
    grid.renderOrder = -10;
    thermHide.push(grid);
    scene.add(grid);
  }

  // Buildings: OSM footprints and parts extruded from the ground under them
  // (flat roofs), walls and roof in their tone, all in one geometry.
  {
    const pos = [];
    const col = [];
    const heat = [];
    const walls = WALLS.map((c, i) => Object.assign(new T.Color(c), { heat: WALL_HEAT[i] }));
    const roofs = ROOFS.map((c, i) => Object.assign(new T.Color(c), { heat: ROOF_HEAT[i] }));
    const put = (c, ...pts) => {
      for (const p of pts) {
        pos.push(p[0], p[1], p[2]);
        col.push(c.r, c.g, c.b);
        heat.push(c.heat);
      }
    };
    for (const b of W.buildings) {
      const P = b.pts;
      const z0 = b.base + b.min;
      const z1 = b.base + b.h;
      const wc = walls[b.tone];
      for (let i = 0; i < P.length; i++) {
        const [ax, ay] = P[i];
        const [bx, by] = P[(i + 1) % P.length];
        put(wc, [ax, ay, z0], [bx, by, z0], [bx, by, z1]);
        put(wc, [ax, ay, z0], [bx, by, z1], [ax, ay, z1]);
      }
      for (const [i, j, k] of T.ShapeUtils.triangulateShape(
        P.map(([x, y]) => new T.Vector2(x, y)),
        [],
      )) {
        const [a, bb, c] = [P[i], P[j], P[k]];
        const up = (bb[0] - a[0]) * (c[1] - a[1]) - (bb[1] - a[1]) * (c[0] - a[0]) > 0;
        put(roofs[b.tone], [a[0], a[1], z1], ...(up ? [[bb[0], bb[1], z1], [c[0], c[1], z1]] : [[c[0], c[1], z1], [bb[0], bb[1], z1]]));
      }
    }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new T.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    thermGeo.push({ g, day: g.getAttribute("color"), heat, veg: null, ir: {} });
    scene.add(new T.Mesh(g, lambert(0xffffff, { vertexColors: true, side: T.DoubleSide })));
  }

  // Trees: instanced canopies and trunks.
  let leafMat;
  let leaf;
  {
    leafMat = lambert(SNOW ? 0x2f4a38 : 0x3d6133, { flatShading: true, heat: SNOW ? 0.16 : 0.26, veg: 1 });
    // Spruce are cones, not balls.
    let crown = new T.IcosahedronGeometry(1, 1);
    if (SNOW) {
      crown = new T.ConeGeometry(1, 3.4, 7);
      crown.rotateX(Math.PI / 2);
    }
    leaf = new T.InstancedMesh(crown, leafMat, W.trees.length);
    // One colour per crown, white except in the plant-health view, where
    // each tree is painted by its own health: that a few of them are in
    // trouble is the thing that view is for. (White rather than absent so
    // the shader is the same one in every view.)
    const plain = new Float32Array(W.trees.length * 3).fill(1);
    const health = new Float32Array(W.trees.length * 3);
    const c = new T.Color();
    W.trees.forEach((t, i) => {
      palColor("ndvi", W.treeHealth(t), c);
      health.set([c.r, c.g, c.b], i * 3);
    });
    leaf.userData.plain = new T.InstancedBufferAttribute(plain, 3);
    leaf.userData.health = new T.InstancedBufferAttribute(health, 3);
    leaf.instanceColor = leaf.userData.plain;
    const trunkGeo = new T.CylinderGeometry(0.22, 0.3, 1, 6);
    trunkGeo.rotateX(Math.PI / 2);
    trunkGeo.translate(0, 0, 0.5);
    const trunk = new T.InstancedMesh(trunkGeo, lambert(0x4a3a2a, { heat: 0.34 }), W.trees.length);
    const m = new T.Matrix4();
    W.trees.forEach((t, i) => {
      m.compose(new T.Vector3(t.x, t.y, t.z + t.h * 0.62), new T.Quaternion(), new T.Vector3(t.r, t.r, t.r * 1.2));
      leaf.setMatrixAt(i, m);
      m.compose(new T.Vector3(t.x, t.y, t.z), new T.Quaternion(), new T.Vector3(1, 1, t.h * 0.55));
      trunk.setMatrixAt(i, m);
    });
    scene.add(leaf, trunk);
  }

  // Things that move, and the warm ones among them.
  // Bodies and engines: the warmest things in the picture, and the reason
  // anybody switches to this camera.
  const hotLambert = (c, heat = 0.94) => lambert(c, { heat });

  // 1.72 m, and shaped so it still reads as a person from 60 m up: shoulders
  // wider than the waist, a torso narrower front to back than across, and two
  // legs. A plain cylinder at this size is a post. X is forward, as with the
  // cars, so the group turns to the walker's heading in sync().
  // Low and long, which is most of why a camera forty metres up can tell
  // one from a child at all.
  function dog(clothes) {
    const g = new T.Group();
    const coat = hotLambert(new T.Color(clothes[0] / 255, clothes[1] / 255, clothes[2] / 255));
    const body = new T.Mesh(new T.BoxGeometry(0.72, 0.26, 0.3), coat);
    body.position.z = 0.42;
    g.add(body);
    const head = new T.Mesh(new T.BoxGeometry(0.24, 0.2, 0.2), coat);
    head.position.set(0.44, 0, 0.52);
    g.add(head);
    const tail = new T.Mesh(new T.BoxGeometry(0.26, 0.06, 0.06), coat);
    tail.position.set(-0.44, 0, 0.5);
    g.add(tail);
    const legGeo = new T.CylinderGeometry(0.045, 0.04, 0.3, 5);
    for (const [x, y] of [
      [0.26, 0.1],
      [0.26, -0.1],
      [-0.26, 0.1],
      [-0.26, -0.1],
    ]) {
      const l = new T.Mesh(legGeo, coat);
      l.rotation.x = Math.PI / 2;
      l.position.set(x, y, 0.15);
      g.add(l);
    }
    scene.add(g);
    return g;
  }

  // A child is about three quarters the height of the adults, which is also
  // most of why they are harder to find from the air.
  function person(clothes, small, wear = {}) {
    const g = new T.Group();
    if (small) g.scale.setScalar(0.72);
    const rgb = (c) => new T.Color(c[0] / 255, c[1] / 255, c[2] / 255);
    const cloth = hotLambert(rgb(clothes));
    // Legs in their own colour, and the two things worn that a camera can
    // pick out from above: a pack on the back and a hat. They are in the
    // picture because a search can ask for them, and a photo that did not
    // show the backpack it says it matched on would be the tree-canopy
    // problem over again.
    const legCloth = wear.legs ? hotLambert(rgb(wear.legs)) : cloth;
    if (wear.pack) {
      const pack = new T.Mesh(new T.BoxGeometry(0.2, 0.3, 0.42), lambert(0x2f3b52, { heat: 0.5 }));
      pack.position.set(-0.2, 0, 1.2);
      g.add(pack);
    }
    // A face, for the ones who have one: a flat picture on the front of
    // the head, facing the way they walk and blank from behind. Whether a
    // camera gets it depends on being in front of them and close enough,
    // which is how it is with real faces. Daylight only: neither of the
    // other cameras sees a face.
    if (wear.face) {
      const tex = new T.TextureLoader().load(wear.face);
      tex.colorSpace = T.SRGBColorSpace;
      // Larger than the head it sits on. A face at life size is a dozen
      // pixels from where an aircraft flies, and the point of it here is
      // that you can tell one child from another.
      const geo = new T.PlaneGeometry(0.42, 0.42);
      geo.rotateX(Math.PI / 2);
      geo.rotateZ(Math.PI / 2);
      const face = new T.Mesh(geo, new T.MeshBasicMaterial({ map: tex, side: T.FrontSide }));
      face.position.set(0.13, 0, 1.64);
      thermHide.push(face);
      g.add(face);
    }
    if (wear.hat) {
      const hatGeo = new T.CylinderGeometry(0.2, 0.2, 0.05, 10);
      hatGeo.rotateX(Math.PI / 2);
      const hat = new T.Mesh(hatGeo, lambert(0xe9e2cf, { heat: 0.55 }));
      hat.position.z = 1.71;
      g.add(hat);
    }
    const legGeo = new T.CylinderGeometry(0.1, 0.085, 0.85, 6);
    legGeo.rotateX(Math.PI / 2);
    legGeo.translate(0, 0, 0.425);
    for (const y of [-0.095, 0.095]) {
      const leg = new T.Mesh(legGeo, legCloth);
      leg.position.y = y;
      g.add(leg);
    }
    const torsoGeo = new T.CylinderGeometry(0.23, 0.17, 0.65, 8);
    torsoGeo.rotateX(Math.PI / 2);
    const torso = new T.Mesh(torsoGeo, cloth);
    torso.position.z = 1.17;
    torso.scale.x = 0.62;
    g.add(torso);
    const head = new T.Mesh(new T.SphereGeometry(0.115, 8, 6), hotLambert(0xd8b08c));
    head.position.z = 1.605;
    g.add(head);
    scene.add(g);
    return g;
  }
  // Built as they are needed rather than once at the start: a scenario adds
  // people to the world after this scene exists, and anyone the list missed
  // was invisible in every camera view. A ring drawn round somebody who
  // isn't there is worse than no ring.
  const people = new Map();
  function syncPeople() {
    for (const q of W.people) {
      if (!people.has(q.id)) {
        const body = q.dog ? dog(q.clothes) : person(q.clothes, q.child, q);
        // Hare to moose: the same animal, at its own size.
        if (q.dog && q.size) body.scale.setScalar(q.size);
        people.set(q.id, body);
      }
    }
    for (const [id, g] of people) {
      if (!W.people.some((q) => q.id === id)) {
        scene.remove(g);
        people.delete(id);
      }
    }
  }
  const tak = W.tak.map((p) => [p, person([60, 80, 60])]);

  const cars = W.cars.map((c) => {
    const g = new T.Group();
    const body = new T.Mesh(new T.BoxGeometry(4.4, 1.9, 1.0), hotLambert(0x4d5a44, 0.82));
    body.position.z = 0.7;
    const cab = new T.Mesh(new T.BoxGeometry(2.2, 1.7, 0.6), hotLambert(0x3c4636, 0.9));
    cab.position.set(-0.3, 0, 1.45);
    g.add(body, cab);
    scene.add(g);
    return [c, g];
  });

  // Dev traffic: one instanced body and cab for every car, however many.
  const TRAFFIC_MAX = 3000;
  const trafficBody = new T.InstancedMesh(new T.BoxGeometry(4.4, 1.9, 1.0).translate(0, 0, 0.7), hotLambert(0xffffff, 0.82), TRAFFIC_MAX);
  const trafficCab = new T.InstancedMesh(new T.BoxGeometry(2.2, 1.7, 0.6).translate(-0.3, 0, 1.45), hotLambert(0xffffff, 0.9), TRAFFIC_MAX);
  // What a car park actually looks like from the air: mostly white, silver and
  // black, with a few saturated ones. One olive for every car read as a convoy.
  const CAR_PAINT = [0xe8e8e6, 0xe8e8e6, 0xb9bcc0, 0xb9bcc0, 0x2a2c30, 0x2a2c30, 0x8d1f1f, 0x1e3a6b, 0x6e7378, 0xa8a49c];
  {
    const c = new T.Color();
    for (let i = 0; i < TRAFFIC_MAX; i++) {
      c.setHex(CAR_PAINT[i % CAR_PAINT.length]);
      trafficBody.setColorAt(i, c);
      trafficCab.setColorAt(i, c.clone().multiplyScalar(0.75));
    }
  }
  for (const m of [trafficBody, trafficCab]) {
    m.count = 0;
    m.frustumCulled = false;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    scene.add(m);
  }
  // A submarine on the surface: most of it is under the water. A long dark
  // back awash, the sail standing out of it, and a line of white where it
  // pushes the water. X is forward, as with the cars.
  const boat = new T.Group();
  {
    const hullMat = lambert(0x1d2226, { heat: 0.3 });
    const hull = new T.Mesh(new T.CylinderGeometry(3.6, 3.6, 62, 14).rotateZ(Math.PI / 2), hullMat);
    hull.position.z = -2.3;
    const bow = new T.Mesh(new T.SphereGeometry(3.6, 12, 8), hullMat);
    bow.position.set(31, 0, -2.3);
    const stern = new T.Mesh(new T.ConeGeometry(3.6, 12, 12).rotateZ(Math.PI / 2), hullMat);
    stern.position.set(-37, 0, -2.3);
    const sail = new T.Mesh(new T.BoxGeometry(9, 2.4, 5.2), hullMat);
    sail.position.set(7, 0, 3.2);
    const planes = new T.Mesh(new T.BoxGeometry(2.2, 8, 0.35), hullMat);
    planes.position.set(8, 0, 4);
    const mast = new T.Mesh(new T.CylinderGeometry(0.16, 0.16, 3.4, 6).rotateX(Math.PI / 2), hullMat);
    mast.position.set(8.5, 0, 7.4);
    const wake = new T.Mesh(new T.PlaneGeometry(70, 7), lambert(0xdfe8ee, { heat: 0.12, transparent: true, opacity: 0.55 }));
    wake.position.set(-52, 0, 0.06);
    boat.add(hull, bow, stern, sail, planes, mast, wake);
    boat.visible = false;
    scene.add(boat);
  }
  const tmp = new T.Object3D();
  function syncTraffic() {
    const ship = W.traffic.find((c) => c.vessel);
    boat.visible = !!ship;
    if (ship) {
      boat.position.set(ship.x, ship.y, 0);
      boat.rotation.set(0, 0, Math.PI / 2 - ship.hdg);
    }
    const cars = ship ? W.traffic.filter((c) => !c.vessel) : W.traffic;
    const n = Math.min(cars.length, TRAFFIC_MAX);
    for (let i = 0; i < n; i++) {
      const c = cars[i];
      tmp.position.set(c.x, c.y, W.groundZ(c.x, c.y));
      tmp.rotation.set(0, 0, Math.PI / 2 - c.hdg);
      tmp.updateMatrix();
      trafficBody.setMatrixAt(i, tmp.matrix);
      trafficCab.setMatrixAt(i, tmp.matrix);
    }
    for (const m of [trafficBody, trafficCab]) {
      m.count = n;
      m.instanceMatrix.needsUpdate = true;
    }
  }

  const droneMat = hotLambert(0x222428, 0.76);
  const robots = W.robots.map((r) => {
    const g = new T.Group();
    if (r.kind === "ptz") {
      const poleGeo = new T.CylinderGeometry(0.12, 0.15, 1, 8);
      poleGeo.rotateX(Math.PI / 2);
      poleGeo.translate(0, 0, 0.5);
      const pole = new T.Mesh(poleGeo, lambert(0x7a7f85, { heat: 0.5 }));
      pole.scale.z = r.alt;
      const head = new T.Group();
      const housing = new T.Mesh(new T.BoxGeometry(0.3, 0.6, 0.3), hotLambert(0xe8e8e8, 0.62));
      housing.position.y = 0.15;
      head.add(housing);
      head.position.z = r.alt + 0.25;
      g.add(pole, head);
      g.userData.head = head;
    } else {
      // A quad reads as a quad from the air mostly by its rotor discs: two
      // crossed sticks 5 cm thick are a couple of pixels of nothing at the
      // distance one drone watches another from. Body, four arms with motor
      // pods, and a spinning disc over each.
      const body = new T.Mesh(new T.BoxGeometry(0.34, 0.34, 0.10), droneMat);
      const shell = new T.Mesh(new T.BoxGeometry(0.22, 0.26, 0.09), droneMat);
      shell.position.z = 0.08;
      g.add(body, shell);
      const discMat = new T.MeshBasicMaterial({ color: 0xd8dde2, transparent: true, opacity: 0.33, side: T.DoubleSide });
      const discGeo = new T.CircleGeometry(0.15, 14);
      const podGeo = new T.CylinderGeometry(0.045, 0.045, 0.09, 8);
      podGeo.rotateX(Math.PI / 2);
      for (const a of [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4]) {
        const arm = new T.Mesh(new T.BoxGeometry(0.5, 0.07, 0.05), droneMat);
        arm.position.set(Math.cos(a) * 0.25, Math.sin(a) * 0.25, 0);
        arm.rotation.z = a;
        const pod = new T.Mesh(podGeo, droneMat);
        pod.position.set(Math.cos(a) * 0.5, Math.sin(a) * 0.5, 0.03);
        const disc = new T.Mesh(discGeo, discMat);
        disc.position.set(Math.cos(a) * 0.5, Math.sin(a) * 0.5, 0.09);
        g.add(arm, pod, disc);
      }
      const light = new T.Mesh(new T.SphereGeometry(0.06, 6, 4), new T.MeshBasicMaterial({ color: 0xff3030 }));
      light.position.set(0, -0.2, -0.05);
      g.add(light);
      g.userData.light = light;
    }
    scene.add(g);
    return [r, g];
  });

  function sync() {
    syncPeople();
    for (const [id, g] of people) {
      const p = W.people.find((q) => q.id === id);
      if (!p) continue;
      g.position.set(p.x, p.y, W.groundZ(p.x, p.y));
      g.rotation.z = Math.PI / 2 - p.hdg;
    }
    for (const [p, g] of tak) {
      g.position.set(p.x, p.y, W.groundZ(p.x, p.y));
      g.rotation.z = Math.PI / 2 - p.hdg;
    }
    for (const [c, g] of cars) {
      g.position.set(c.x, c.y, W.groundZ(c.x, c.y));
      g.rotation.z = Math.PI / 2 - c.hdg;
    }
    syncTraffic();
    for (const [r, g] of robots) {
      if (r.kind === "ptz") {
        g.position.set(r.x, r.y, r.gz);
        g.userData.head.rotation.set(0, 0, -r.hdg);
      } else {
        g.position.set(r.x, r.y, W.zOf(r) + 0.15);
        g.rotation.z = -r.hdg;
        g.userData.light.visible = !irPal && Math.sin(W.t * 6 + r.x) > 0.3;
      }
    }
  }

  // Which thermal palette is showing, or null for the daylight camera.
  let irPal = null;
  const tmpC = new T.Color();
  function setIR(on, palette = "white") {
    const want = on ? (IR_PALETTES[palette] || palette === "ndvi" ? palette : "white") : null;
    const by = want === "ndvi" ? "veg" : "heat";
    if (want === irPal) return;
    irPal = want;
    for (const t of therm) {
      if (want === "ndvi" && t.m === leafMat) t.m.color.setRGB(1, 1, 1);
      else if (want) palColor(want, t[by], t.m.color);
      else t.m.color.copy(t.day);
    }
    // Per-vertex surfaces: a second set of colours, made once per palette
    // and swapped in, so switching costs nothing after the first time.
    for (const t of thermGeo) {
      if (want && !t.ir[want]) {
        const arr = new Float32Array(t.heat.length * 3);
        for (let i = 0; i < t.heat.length; i++) {
          palColor(want, by === "veg" ? (t.veg ? t.veg[i] : 0.04) : t.heat[i], tmpC);
          arr[i * 3] = tmpC.r;
          arr[i * 3 + 1] = tmpC.g;
          arr[i * 3 + 2] = tmpC.b;
        }
        t.ir[want] = new T.Float32BufferAttribute(arr, 3);
      }
      t.g.setAttribute("color", want ? t.ir[want] : t.day);
    }
    // Car paint is a daylight property; in thermal a car is as warm as its
    // engine whatever colour it was sprayed.
    // Swapped for an all-white set rather than taken away, so the shader
    // stays the same one and the roster thumbnails (always daylight) can
    // flip back and forth ten times a second for nothing.
    for (const m of [trafficBody, trafficCab]) {
      if (!m.instanceColor) continue;
      m.userData.paint = m.userData.paint ?? m.instanceColor;
      m.userData.plain = m.userData.plain ?? new T.InstancedBufferAttribute(new Float32Array(m.userData.paint.count * 3).fill(1), 3);
      m.instanceColor = want ? m.userData.plain : m.userData.paint;
    }
    for (const o of thermHide) o.visible = !want;
    // A crown is solid to the eye and not to a thermal camera: it is cold
    // leaf with gaps in it, and on a sensor this coarse a warm body behind
    // the thin part shows as a glow through it. The detection model counts
    // the same thing (THIN_LEAF in js/world.js), which is what lets a
    // thermal aircraft find someone the daylight one flies straight over.
    const thermal = !!want && want !== "ndvi";
    leafMat.transparent = thermal;
    leafMat.opacity = thermal ? 0.7 : 1;
    leaf.instanceColor = want === "ndvi" ? leaf.userData.health : leaf.userData.plain;
    // Heat does not come from where the light is. An even glow so a
    // surface shows at its own warmth, and a little from the sun's side
    // because the faces it has been on are the warmer ones.
    hemi.color.setHex(want ? 0xffffff : 0xe6eef5);
    hemi.groundColor.setHex(want ? 0xffffff : 0x4a5236);
    hemi.intensity = want ? 2.75 : 0.75;
    sun.color.setHex(want ? 0xffffff : 0xfff2dd);
    sun.intensity = want ? 0.55 : 3.1;
    sky.material.uniforms.ir.value = want ? 1 : 0;
    if (want) {
      if (want === "ndvi") {
        // No reading for the sky: the same flat grey as anything else
        // that is not a plant.
        sky.material.uniforms.irTop.value.setRGB(0.05, 0.05, 0.06);
        sky.material.uniforms.irHor.value.setRGB(0.09, 0.09, 0.1);
        scene.fog.color.setRGB(0.12, 0.12, 0.13);
      } else {
        palColor(want, 0.0, sky.material.uniforms.irTop.value);
        palColor(want, 0.16, sky.material.uniforms.irHor.value);
        palColor(want, 0.3, scene.fog.color);
      }
    } else scene.fog.color.setHex(DAY.haze);
  }

  const camera = new T.PerspectiveCamera(50, 1, 0.3, 4000);
  camera.up.set(0, 0, 1);
  const look = new T.Vector3();

  // Draws robot r's view with `renderer` at w x h CSS pixels.
  function renderView(renderer, r, w, h, o = {}) {
    sync();
    for (const [rr, g] of robots) g.visible = rr !== r || r.kind === "ptz";
    if (r.kind === "ptz") robots.find(([rr]) => rr === r)[1].userData.head.visible = false;
    const c = makeCam(r, w, h);
    camera.aspect = w / h;
    camera.fov = (2 * Math.atan(Math.tan(hfovOf(r) / 2) / camera.aspect)) / D2R;
    camera.updateProjectionMatrix();
    camera.position.set(c.px, c.py, c.pz);
    look.set(c.px + c.f[0], c.py + c.f[1], c.pz + c.f[2]);
    camera.lookAt(look);
    sky.position.copy(camera.position);
    setIR(!!o.ir, o.palette);
    renderer.render(scene, camera);
    for (const [, g] of robots) {
      g.visible = true;
      if (g.userData.head) g.userData.head.visible = true;
    }
  }

  // ---- HUD -------------------------------------------------------------------

  const HUD = "rgba(220,255,235,0.95)";
  const HUD_DIM = "rgba(220,255,235,0.55)";

  function text(ctx, s, x, y, { size = 13, align = "left", color = HUD, weight = 500 } = {}) {
    ctx.font = `${weight} ${size}px ui-monospace, "JetBrains Mono", "Cascadia Mono", Menlo, monospace`;
    ctx.textAlign = align;
    ctx.textBaseline = "alphabetic";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0,0,0,0.55)";
    ctx.strokeText(s, x, y);
    ctx.fillStyle = color;
    ctx.fillText(s, x, y);
  }

  function noise(ctx, w, h, amt) {
    for (let i = 0; i < 40 * amt; i++) {
      ctx.fillStyle = `rgba(255,255,255,${Math.random() * 0.25 * amt})`;
      ctx.fillRect(0, Math.random() * h, w, Math.random() * 3);
    }
  }

  // The HUD for robot r, on a transparent 2D canvas over its view.
  function hud(ctx, w, h, r, o = {}) {
    const c = makeCam(r, w, h);
    const cx = w / 2;
    const cy = h / 2;
    ctx.save();
    ctx.lineCap = "round";
    if (o.noise) noise(ctx, w, h, o.noise);
    // Two designs under test, switched globally from the palette (Dev).
    if (GCS.state?.hudStyle === "pins") {
      arMarkers(ctx, w, h, r, c, { only: ["area", "home"] });
      GCS.pins.draw(ctx, w, h, r, c, { toCam, proj, NEAR });
    } else arMarkers(ctx, w, h, r, c);

    // Reticle and range to ground.
    ctx.strokeStyle = HUD;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      ctx.moveTo(cx + dx * 8, cy + dy * 8);
      ctx.lineTo(cx + dx * 22, cy + dy * 22);
    }
    ctx.stroke();
    ctx.fillStyle = HUD;
    ctx.beginPath();
    ctx.arc(cx, cy, 1.6, 0, Math.PI * 2);
    ctx.fill();
    const g = groundRay(r, 0, 0, 3000);
    text(ctx, g ? `RNG ${fmtDist(g.range)}` : "RNG ---", cx + 28, cy + 26, { size: 11, color: HUD_DIM });

    // Horizon ticks.
    const hy = cy + c.fpx * Math.tan(c.pitch);
    if (hy > 0 && hy < h) {
      ctx.strokeStyle = HUD_DIM;
      ctx.beginPath();
      ctx.moveTo(cx - 300, hy);
      ctx.lineTo(cx - 240, hy);
      ctx.moveTo(cx + 240, hy);
      ctx.lineTo(cx + 300, hy);
      ctx.stroke();
    }

    // Heading tape.
    const hdeg = wrap360(r.hdg / D2R);
    const tapeW = 420;
    const ty = 58;
    ctx.save();
    ctx.beginPath();
    ctx.rect(cx - tapeW / 2, ty - 30, tapeW, 40);
    ctx.clip();
    ctx.strokeStyle = HUD;
    ctx.lineWidth = 1.2;
    for (let d = Math.floor((hdeg - 50) / 5) * 5; d <= hdeg + 50; d += 5) {
      const x = cx + (d - hdeg) * 4.2;
      const major = wrap360(d) % 15 === 0;
      ctx.beginPath();
      ctx.moveTo(x, ty);
      ctx.lineTo(x, ty - (major ? 10 : 5));
      ctx.stroke();
      if (wrap360(d) % 30 === 0) {
        const lab = { 0: "N", 90: "E", 180: "S", 270: "W" }[wrap360(d)] ?? String(wrap360(d)).padStart(3, "0");
        text(ctx, lab, x, ty - 14, { size: 11, align: "center" });
      }
    }
    ctx.restore();
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(cx - 24, ty + 4, 48, 20);
    ctx.strokeStyle = HUD;
    ctx.strokeRect(cx - 24, ty + 4, 48, 20);
    text(ctx, String(Math.round(hdeg) % 360).padStart(3, "0"), cx, ty + 19, { size: 13, align: "center", weight: 700 });

    if (r.kind === "ptz") {
      instrument(ctx, cx - 250, cy, "ZOOM", `${r.zoom.toFixed(1)}×`, "", r.zoom, 1);
      // A fixed camera's height is a fact about its mast, not something to
      // fly: say so, or it reads as a control next to ZOOM.
      instrument(ctx, cx + 250, cy, "HEIGHT", r.alt.toFixed(0), "m", r.alt, 5, "FIXED MAST");
    } else {
      const gs = Math.hypot(r.vx, r.vy);
      instrument(ctx, cx - 250, cy, "GS", gs.toFixed(1), "m/s", gs, 2);
      instrument(ctx, cx + 250, cy, "ALT", r.alt.toFixed(0), "m", r.alt, 5, `VS ${r.vz >= 0 ? "+" : ""}${r.vz.toFixed(1)}`);
    }

    // Camera tilt, right edge.
    const gx = w - 34;
    const gy0 = cy - 110;
    const gy1 = cy + 110;
    ctx.strokeStyle = HUD_DIM;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(gx, gy0);
    ctx.lineTo(gx, gy1);
    for (const deg of [20, 0, -30, -60, -90]) {
      const y = gy0 + ((20 - deg) / 110) * (gy1 - gy0);
      ctx.moveTo(gx - 6, y);
      ctx.lineTo(gx, y);
    }
    ctx.stroke();
    const my = gy0 + ((20 - r.gimbal) / 110) * (gy1 - gy0);
    ctx.fillStyle = HUD;
    ctx.beginPath();
    ctx.moveTo(gx - 2, my);
    ctx.lineTo(gx - 12, my - 6);
    ctx.lineTo(gx - 12, my + 6);
    ctx.fill();
    text(ctx, `${Math.round(r.gimbal)}°`, gx - 16, my + 4, { size: 11, align: "right" });
    text(ctx, "CAM", gx, gy0 - 10, { size: 10, align: "center", color: HUD_DIM });

    // Status, bottom-left.
    const bl = h - 22;
    if (r.kind === "ptz") {
      text(ctx, "POWER MAINS", 20, bl - 36);
      text(ctx, "LINK WIRED", 20, bl - 18);
    } else {
      const bat = r.battery;
      const mins = r.drain > 0 ? Math.max(0, (bat - 8) / (r.drain * 1.3) / 60) : 99;
      text(ctx, `BAT ${Math.round(bat)}%  ~${mins.toFixed(0)} min`, 20, bl - 36, { color: bat < 15 ? "#ff6b6b" : bat < 25 ? "#ffb547" : HUD });
      const m = r.mesh;
      const lk = m ? `MESH ${m.hops.length}H ${m.mbps.toFixed(1)} Mb/s` : "NO MESH ROUTE";
      text(ctx, lk, 20, bl - 18, { color: !m ? "#ff5d5d" : r.link < 45 ? "#ffb547" : HUD });
    }
    text(ctx, `${o.ir ? (o.palette === "ndvi" ? "NDVI" : "IR") : r.thermal ? "EO+IR" : r.ndvi ? "EO+NDVI" : "EO"}  ${r.mode}${o.precision ? "  PRECISION" : ""}`, 20, bl, { color: HUD_DIM });
    // Say which camera and which way round it is: in black-hot the warm
    // things are the dark ones, and nothing else on screen tells you.
    if (o.ir) {
      const s2 = o.palette === "ndvi" ? "PLANT HEALTH (NDVI) · RED POOR · GREEN GOOD · GREY NOT A PLANT" : `THERMAL · ${IR_PALETTES[o.palette]?.name ?? "WHITE HOT"}`;
      ctx.font = `700 13px ui-monospace, "JetBrains Mono", "Cascadia Mono", Menlo, monospace`;
      const tw = ctx.measureText(s2).width;
      const by = bl - 82; // above the three status lines
      ctx.fillStyle = HUD;
      ctx.fillRect(20, by, tw + 16, 22);
      ctx.fillStyle = "#000";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(s2, 28, by + 16);
    }
    ctx.restore();
  }

  function instrument(ctx, x, y, label, value, unit, raw, step, sub) {
    ctx.save();
    ctx.strokeStyle = HUD_DIM;
    ctx.lineWidth = 1;
    const left = x < ctx.canvas.clientWidth / 2;
    const ppu = 30 / step;
    for (let v = Math.floor((raw - 4 * step) / step) * step; v <= raw + 4 * step; v += step) {
      const yy = y - (v - raw) * ppu;
      if (Math.abs(yy - y) > 90 || v < 0) continue;
      ctx.beginPath();
      ctx.moveTo(x + (left ? 34 : -34), yy);
      ctx.lineTo(x + (left ? 42 : -42), yy);
      ctx.stroke();
    }
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(x - 32, y - 13, 64, 26);
    ctx.strokeStyle = HUD;
    ctx.strokeRect(x - 32, y - 13, 64, 26);
    ctx.restore();
    text(ctx, value, x, y + 5, { size: 15, align: "center", weight: 700 });
    text(ctx, `${label} ${unit}`.trim(), x, y - 20, { size: 10, align: "center", color: HUD_DIM });
    if (sub) text(ctx, sub, x, y + 30, { size: 10, align: "center", color: HUD_DIM });
  }

  // Everything the GCS knows about, where it is in the picture, or as an
  // arrow at the edge when out of view (robots, detections, tasks).
  function arMarkers(ctx, w, h, self, c, { only = null } = {}) {
    let things = [];
    for (const r of W.robots) {
      if (r === self) continue;
      things.push({ x: r.x, y: r.y, z: W.zOf(r) + (r.kind === "ptz" ? 0.3 : 0), kind: "robot", label: r.name, color: r.color, edge: r.kind !== "ptz" });
    }
    const gz = W.groundZ;
    for (const p of W.tak) things.push({ x: p.x, y: p.y, z: gz(p.x, p.y) + 1.8, kind: "tak", label: p.id, color: "#3ee0e0" });
    for (const car of W.cars) things.push({ x: car.x, y: car.y, z: gz(car.x, car.y) + 1.6, kind: "tak", label: "CONVOY", color: "#6aa8ff" });
    for (const d of W.detections) {
      const stale = W.t - d.t > W.DET_FADE;
      things.push({ x: d.x, y: d.y, z: gz(d.x, d.y) + 1, kind: "det", label: `${d.kind.toUpperCase()} ${Math.round(d.conf * 100)}%`, color: stale ? "#aaaaaa" : "#ffd84a", edge: !stale });
    }
    for (const m of W.markers) things.push({ x: m.x, y: m.y, z: gz(m.x, m.y), kind: "marker", label: m.label, color: "#ff7ad9" });
    for (const a of W.areas) {
      const p = a.geom.type === "point" || a.geom.type === "object" ? W.areaAnchor(a) : W.nearestOn(a, c.px, c.py);
      things.push({ x: p.x, y: p.y, z: gz(p.x, p.y), kind: "area", label: `${a.id} ${a.name}`, color: "#7cf0c0", edge: self.area === a.id });
    }
    things.push({ x: W.home.x, y: W.home.y, z: gz(W.home.x, W.home.y), kind: "home", label: "HOME", color: "#ffffff" });
    if (only) things = things.filter((t) => only.includes(t.kind));

    for (const t of things) {
      const v = toCam(c, t.x, t.y, t.z);
      const dist = Math.hypot(t.x - c.px, t.y - c.py, t.z - c.pz);
      let onScreen = false;
      let sx;
      let sy;
      if (v[2] > NEAR) {
        [sx, sy] = proj(c, v);
        onScreen = sx > 10 && sx < w - 10 && sy > 10 && sy < h - 10;
      }
      if (onScreen) {
        ctx.strokeStyle = t.color;
        ctx.fillStyle = t.color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        if (t.kind === "robot") {
          const s = 10;
          for (const [ax, ay] of [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ]) {
            ctx.moveTo(sx + ax * s, sy + ay * s - ay * 4);
            ctx.lineTo(sx + ax * s, sy + ay * s);
            ctx.lineTo(sx + ax * s - ax * 4, sy + ay * s);
          }
          ctx.stroke();
        } else if (t.kind === "tak") {
          ctx.arc(sx, sy, 6, 0, Math.PI * 2);
          ctx.stroke();
        } else if (t.kind === "det") {
          ctx.moveTo(sx, sy - 9);
          ctx.lineTo(sx + 9, sy);
          ctx.lineTo(sx, sy + 9);
          ctx.lineTo(sx - 9, sy);
          ctx.closePath();
          ctx.stroke();
        } else if (t.kind === "area") {
          ctx.arc(sx, sy, 12, 0, Math.PI * 2);
          ctx.moveTo(sx + 4, sy);
          ctx.arc(sx, sy, 4, 0, Math.PI * 2);
          ctx.stroke();
        } else if (t.kind === "marker") {
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx - 6, sy - 14);
          ctx.lineTo(sx + 6, sy - 14);
          ctx.closePath();
          ctx.fill();
        } else {
          text(ctx, "H", sx, sy + 4, { size: 14, align: "center", weight: 700, color: t.color });
        }
        text(ctx, t.label, sx + 14, sy - 4, { size: 11, color: t.color, weight: 600 });
        text(ctx, fmtDist(dist), sx + 14, sy + 9, { size: 10, color: HUD_DIM });
      } else if (t.edge) {
        let ex = v[0];
        let ey = -v[1];
        if (v[2] <= NEAR) {
          ex = -ex || 0.001;
          ey = -ey;
        }
        const ang = Math.atan2(ey, ex);
        const rx = w / 2 - 34;
        const ry = h / 2 - 70;
        const k = Math.min(rx / Math.abs(Math.cos(ang) || 1e-6), ry / Math.abs(Math.sin(ang) || 1e-6));
        const px = w / 2 + Math.cos(ang) * k;
        const py = h / 2 + Math.sin(ang) * k;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(ang);
        ctx.fillStyle = t.color;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.moveTo(10, 0);
        ctx.lineTo(-4, -7);
        ctx.lineTo(-4, 7);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        text(ctx, t.label, px - Math.cos(ang) * 18, py - Math.sin(ang) * 18 + 4, { size: 10, align: "center", color: t.color });
      }
    }
  }

  // The peek window has no HUD, but it should still say what it is holding
  // on to, so it gets the ring on its own.
  // The peek window's whole overlay: the symbols, and a ring on whatever is
  // being followed.
  function bareOverlay(ctx, w, h, r) {
    if (!r) return;
    const c = makeCam(r, w, h);
    GCS.pins.drawBare(ctx, w, h, r, c, { toCam, proj, NEAR });
  }
  function followRing(ctx, w, h, r) {
    const ref = r?.track;
    const o = ref && W.trackable(ref);
    if (!o) return;
    const c = makeCam(r, w, h);
    const v = toCam(c, o.x, o.y, W.groundZ(o.x, o.y) + 1);
    if (v[2] < NEAR) return;
    const p = proj(c, v);
    if (!p) return;
    const rad = Math.max(10, Math.min(26, 1400 / Math.max(20, v[2])));
    GCS.pins.followRing(ctx, p[0], p[1], rad);
  }
  GCS.fpv = { IR_PALETTES, renderView, hud, followRing, bareOverlay, groundRay, footprint, HFOV };
})();
