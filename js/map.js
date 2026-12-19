// The fleet map, on MapLibre GL (as in SpiriDevelopmentKit/debug-map). The
// mock world is GeoJSON: ground as fills, buildings and trees extruded, on
// terrain made from the hill's heights, so the map can be pitched into 3D.
// It's Citadel Hill, Halifax, at debug-map's origin, and lines up with real
// imagery; nothing loads from the network unless the satellite layer is on.
//
// Geometry that lies on the ground (camera footprints, trails, mission paths,
// go-to and orbit intents) is GeoJSON too, refreshed a few times a second.
// Things that are labelled or fly (robots, TAK, detections, markers) are
// drawn every frame on a canvas over the map, placed with map.project, with
// a stem down to the ground showing each robot's height.
//
// The same code makes the overview map and the minimap in remote view.

(function () {
  const { rgb, hex, D2R } = GCS.util;
  const W = GCS.world;
  const maplibregl = window.maplibregl;

  // ---- Georeference -----------------------------------------------------

  const ORIGIN = [-63.58028, 44.6475];
  const M_LAT = 111320;
  const M_LNG = M_LAT * Math.cos(ORIGIN[1] * D2R);
  const ll = (x, y) => [ORIGIN[0] + x / M_LNG, ORIGIN[1] + y / M_LAT];
  const xy = (lngLat) => {
    const lng = lngLat.lng ?? lngLat[0];
    const lat = lngLat.lat ?? lngLat[1];
    return { x: (lng - ORIGIN[0]) * M_LNG, y: (lat - ORIGIN[1]) * M_LAT };
  };
  const ring = (pts) => {
    const r = pts.map(([x, y]) => ll(x, y));
    r.push(r[0]);
    return r;
  };
  const fc = (features) => ({ type: "FeatureCollection", features });
  const polygon = (pts, props) => ({ type: "Feature", properties: props, geometry: { type: "Polygon", coordinates: [ring(pts)] } });
  const line = (pts, props) => ({ type: "Feature", properties: props, geometry: { type: "LineString", coordinates: pts.map(([x, y]) => ll(x, y)) } });
  const circlePts = (cx, cy, r, n = 24) => Array.from({ length: n }, (_, i) => [cx + Math.sin((i / n) * 2 * Math.PI) * r, cy + Math.cos((i / n) * 2 * Math.PI) * r]);

  // ---- Static world as GeoJSON -------------------------------------------

  const GROUND_COLORS = {
    park: "#2c3d26",
    cemetery: "#2e3a28",
    wood: "#24361f",
    pitch: "#33422a",
    lot: "#2f312f",
    water: "#1b3e54",
    pier: "#3d3a35",
    road: "#464a4d",
    pad: "#5a5e62",
    // The hill (Gazebo model surfaces).
    grass: "#2f4228",
    gravel: "#4a463c",
    path: "#3f4042",
    // The mapped area itself, under everything else.
    land: "#20271f",
  };
  // Day: a light map like a printed topo sheet, for reading in sunlight.
  // The overlay (robot labels on dark plates, haloed text) works on both.
  // Beyond the edge of the map data there's nothing: black, not more land.
  // The ground carries on past the edge of the detailed data, in the plain
  // land colour, with the roads and water that run out that far. It was
  // masked to black at the edge for a while, which made a neat rectangle
  // and threw away map that was there.
  const UNMAPPED = "#07090b";
  const THEMES = {
    dark: {
      ground: GROUND_COLORS,
      background: GROUND_COLORS.land,
      trees: "#2c4f27",
      buildings: ["#6f6a62", "#636870", "#74695a", "#5d5752"],
      shade: "#000000",
    },
    day: {
      ground: {
        park: "#c9dfb4",
        cemetery: "#cfdcbf",
        wood: "#a9cc95",
        pitch: "#d6e8bd",
        lot: "#d4d4cf",
        water: "#8fc3e3",
        pier: "#d2c8b6",
        road: "#ffffff",
        pad: "#bfc3c7",
        grass: "#bcd6a2",
        gravel: "#e3d9bf",
        path: "#ecebe6",
        land: "#e9ecdf",
      },
      background: "#e9ecdf",
      trees: "#7fae6a",
      buildings: ["#b9b2a6", "#aeb3ba", "#bfb3a0", "#a9a39a"],
      shade: "#5c5a4a",
    },
  };
  // Snow: a white sheet with the stands shaded and the trail drawn in.
  if (GCS.worldId === "snow") {
    Object.assign(THEMES.day.ground, { land: "#f4f7fa", wood: "#dfe9e4", grass: "#f4f7fa", water: "#cfe3ee", road: "#c9d0d6", park: "#f4f7fa" });
    THEMES.day.trees = "#3f6b52";
    Object.assign(GROUND_COLORS, { land: "#39424a", wood: "#2f3d3a", grass: "#39424a", water: "#2c4656", road: "#59636b", park: "#39424a" });
    THEMES.dark.trees = "#1f3a2c";
    // The camp: tents, vehicles, generator, stores.
    THEMES.day.buildings = ["#7b8163", "#4f5947", "#a0954e", "#8a9196"];
    THEMES.dark.buildings = ["#8a906f", "#66705c", "#b3a85c", "#7d858a"];
    THEMES.day.background = THEMES.day.ground.land;
    THEMES.dark.background = GROUND_COLORS.land;
  }
  const B = W.bounds;
  const land = polygon([[B.x0, B.y0], [B.x1, B.y0], [B.x1, B.y1], [B.x0, B.y1]], { kind: "land" });
  const ground = fc([land, ...W.ground.map((g) => polygon(g.pts, { kind: g.kind }))]);
  // Roads and water run on past the edge of the map data: a mask over
  // everything outside it, so the edge is clean.
  const FAR = 20000;
  const beyond = fc([
    {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          ring([[B.x0 - FAR, B.y0 - FAR], [B.x1 + FAR, B.y0 - FAR], [B.x1 + FAR, B.y1 + FAR], [B.x0 - FAR, B.y1 + FAR]]),
          ring([[B.x0, B.y0], [B.x0, B.y1], [B.x1, B.y1], [B.x1, B.y0]]),
        ],
      },
    },
  ]);
  // The hill's surfaces, one multipolygon of triangles per kind; MapLibre
  // drapes them on the terrain.
  const hill = fc(
    Object.entries(W.hill)
      .filter(([k]) => k !== "wall")
      .map(([kind, v]) => {
        const polys = [];
        for (let i = 0; i < v.length; i += 9) polys.push([[ll(v[i], v[i + 1]), ll(v[i + 3], v[i + 4]), ll(v[i + 6], v[i + 7]), ll(v[i], v[i + 1])]]);
        return { type: "Feature", properties: { kind }, geometry: { type: "MultiPolygon", coordinates: polys } };
      }),
  );
  // OSM footprints and building parts, min..h above the terrain.
  const buildings = fc(W.buildings.map((b) => polygon(b.pts, { h: b.h, min: b.min, tone: b.tone })));
  const trees = fc(W.trees.map((t) => polygon(circlePts(t.x, t.y, t.r, 7), { h: t.h })));

  // Terrain: raster-dem tiles made on the fly from the hill's height grid
  // (terrarium encoding), so the map's 3D, its hillshade and map.project
  // all follow the hill. Flat (0 m) away from it.
  const tileLL = (z, x, y) => {
    const n = 2 ** z;
    return [(x / n) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI];
  };
  let flatTile = null;
  async function demTile(z, x, y) {
    const S = 256;
    const [w, n] = tileLL(z, x, y);
    const [e, s] = tileLL(z, x + 1, y + 1);
    const B = W.hillBox;
    const p0 = xy([w, s]);
    const p1 = xy([e, n]);
    const off = p1.x < B.x0 || p0.x > B.x1 || p1.y < B.y0 || p0.y > B.y1;
    if (off && flatTile) return flatTile.slice(0);
    const cv = new OffscreenCanvas(S, S);
    const ctx = cv.getContext("2d");
    const img = ctx.createImageData(S, S);
    for (let j = 0; j < S; j++) {
      const lat = tileLL(z, x, y + (j + 0.5) / S)[1];
      for (let i = 0; i < S; i++) {
        const lng = w + ((e - w) * (i + 0.5)) / S;
        const h = off ? 0 : W.groundZ((lng - ORIGIN[0]) * M_LNG, (lat - ORIGIN[1]) * M_LAT);
        const v = h + 32768;
        const k = (j * S + i) * 4;
        img.data[k] = Math.floor(v / 256);
        img.data[k + 1] = Math.floor(v) % 256;
        img.data[k + 2] = Math.floor((v - Math.floor(v)) * 256);
        img.data[k + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const buf = await (await cv.convertToBlob({ type: "image/png" })).arrayBuffer();
    if (off) flatTile = buf.slice(0);
    return buf;
  }
  maplibregl.addProtocol("gcsdem", async (params) => {
    const [z, x, y] = params.url.replace("gcsdem://", "").split("/").map(Number);
    return { data: await demTile(z, x, y) };
  });
  const DEM = { type: "raster-dem", tiles: ["gcsdem://{z}/{x}/{y}"], tileSize: 256, encoding: "terrarium", maxzoom: 17 };

  const ex = (kind) => ["match", ["get", kind], ...Object.entries(GROUND_COLORS).flat(), "#333"];

  function style() {
    return {
      version: 8,
      sources: {
        satellite: {
          type: "raster",
          tiles: ["https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
          tileSize: 256,
          maxzoom: 19,
          attribution: "Imagery © Esri, Maxar, Earthstar Geographics",
        },
        ground: { type: "geojson", data: ground },
        beyond: { type: "geojson", data: beyond },
        hill: { type: "geojson", data: hill },
        dem: DEM,
        shade: { ...DEM },
        buildings: { type: "geojson", data: buildings },
        trees: { type: "geojson", data: trees },
        footprints: { type: "geojson", data: fc([]) },
        trails: { type: "geojson", data: fc([]) },
        paths: { type: "geojson", data: fc([]) },
        intents: { type: "geojson", data: fc([]) },
        areas: { type: "geojson", data: fc([]) },
        zones: { type: "geojson", data: fc([]) },
        blocks: { type: "geojson", data: fc([]) },
      },
      terrain: { source: "dem", exaggeration: 1 },
      layers: [
        { id: "background", type: "background", paint: { "background-color": GROUND_COLORS.land } },
        { id: "satellite", type: "raster", source: "satellite", layout: { visibility: "none" } },
        { id: "ground", type: "fill", source: "ground", paint: { "fill-color": ex("kind"), "fill-antialias": false } },
        { id: "hill", type: "fill", source: "hill", paint: { "fill-color": ex("kind"), "fill-antialias": false } },
        { id: "beyond", type: "fill", source: "beyond", layout: { visibility: "none" }, paint: { "fill-color": UNMAPPED, "fill-antialias": false } },
        {
          id: "hillshade",
          type: "hillshade",
          source: "shade",
          paint: { "hillshade-shadow-color": "#000000", "hillshade-highlight-color": "rgba(255,255,255,0.25)", "hillshade-exaggeration": 0.6 },
        },
        // Blocks on offer for a search: the picked ones filled, the rest
        // outlined so they read as there for the taking.
        { id: "block-fill", type: "fill", source: "blocks", paint: { "fill-color": ["case", ["get", "on"], "#12b886", "#f2a900"], "fill-opacity": ["case", ["get", "on"], 0.42, 0.14] } },
        { id: "block-line", type: "line", source: "blocks", paint: { "line-color": ["case", ["get", "on"], "#0b7a5a", "#b97f00"], "line-width": ["case", ["get", "on"], 3, 2], "line-dasharray": [3, 2] } },
        // Keep-out areas: red, hatched by its dashes, named in the middle.
        { id: "zone-fill", type: "fill", source: "zones", paint: { "fill-color": "#e5484d", "fill-opacity": 0.3 } },
        { id: "zone-line", type: "line", source: "zones", paint: { "line-color": "#c62a2f", "line-width": 3 } },
        {
          id: "area-fill",
          type: "fill",
          source: "areas",
          filter: ["==", ["geometry-type"], "Polygon"],
          paint: { "fill-color": taskPaint("taskCovered", false), "fill-opacity": ["case", ["get", "selected"], 0.18, ["coalesce", ["get", "dim"], false], 0.02, 0.08] },
        },
        {
          id: "area-line",
          type: "line",
          source: "areas",
          paint: {
            "line-color": ["case", ["get", "covered"], taskPaint("taskCovered", false), taskPaint("taskOpen", false)],
            "line-width": ["case", ["get", "selected"], 3, 2],
            "line-opacity": ["case", ["coalesce", ["get", "dim"], false], 0.15, ["coalesce", ["get", "faint"], false], 0.5, 0.95],
            "line-dasharray": [4, 2],
          },
        },
        { id: "footprints", type: "fill", source: "footprints", paint: { "fill-color": ["get", "color"], "fill-opacity": ["get", "opacity"] } },
        {
          id: "footprint-edges",
          type: "line",
          source: "footprints",
          // Every footprint has an edge (a drone's as much as a fixed
          // camera's), stronger for the selected robot.
          paint: { "line-color": ["get", "edge"], "line-opacity": ["case", ["get", "selected"], 1, 0.85], "line-width": ["case", ["get", "selected"], 1.8, 1.2] },
        },
        {
          id: "trails",
          type: "line",
          source: "trails",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": ["get", "color"], "line-opacity": ["get", "opacity"], "line-width": 2.4 },
        },
        {
          id: "paths",
          type: "line",
          source: "paths",
          paint: { "line-color": ["get", "color"], "line-opacity": ["get", "opacity"], "line-width": 1.6, "line-dasharray": [3, 3] },
        },
        {
          id: "intents",
          type: "line",
          source: "intents",
          paint: { "line-color": ["get", "color"], "line-opacity": ["coalesce", ["get", "opacity"], 0.9], "line-width": 1.8, "line-dasharray": [2, 2] },
        },
        {
          id: "trees",
          type: "fill-extrusion",
          source: "trees",
          minzoom: 14,
          paint: { "fill-extrusion-color": "#2c4f27", "fill-extrusion-height": ["get", "h"], "fill-extrusion-opacity": 0.95 },
        },
        {
          id: "buildings",
          type: "fill-extrusion",
          source: "buildings",
          paint: {
            "fill-extrusion-color": ["match", ["get", "tone"], 0, "#6f6a62", 1, "#636870", 2, "#74695a", "#5d5752"],
            "fill-extrusion-height": ["get", "h"],
            "fill-extrusion-base": ["get", "min"],
            "fill-extrusion-opacity": 0.95,
          },
        },
      ],
    };
  }

  // ---- Live ground geometry ------------------------------------------------

  const ROUTE_MODES = new Set(["AUTO", "PATROL", "SURVEY"]);

  // The next `len` metres of a robot's route, starting where it is.
  function routeAhead(r, len) {
    const m = r.route;
    const n = m.path.length;
    const out = [[r.x, r.y]];
    let left = len;
    let i = Math.min(m.idx, n - 1);
    for (let k = 0; k < n && left > 0; k++) {
      const prev = out.at(-1);
      const [x, y] = m.path[i];
      const d = Math.hypot(x - prev[0], y - prev[1]);
      if (d >= left) {
        out.push([prev[0] + ((x - prev[0]) * left) / d, prev[1] + ((y - prev[1]) * left) / d]);
        break;
      }
      out.push([x, y]);
      left -= d;
      if (i < n - 1) i++;
      else if (m.loop) i = 0;
      else break;
    }
    return out;
  }

  // An arrowhead on a path's end, pointing the way it goes.
  function chevron(pts, props) {
    const [bx, by] = pts.at(-1);
    let a = pts.length - 2;
    while (a > 0 && Math.hypot(pts[a][0] - bx, pts[a][1] - by) < 1) a--;
    const [ax, ay] = pts[Math.max(a, 0)];
    const h = Math.atan2(bx - ax, by - ay);
    const wing = (o) => [bx - Math.sin(h + o) * 9, by - Math.cos(h + o) * 9];
    return line([wing(0.5), [bx, by], wing(-0.5)], props);
  }

  // Robot colours are pastels for a dark map; on the day map, darker.
  const rgba = (hex, a) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(",")},${a})`;
  const darken = (hex, k = 0.55) => "#" + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, "0")).join("");

  function liveData(s) {
    const foot = [];
    const trail = [];
    const paths = [];
    const intents = [];
    // A filtered list dims what it leaves out (see GCS.ui.mapFocus).
    const focus = GCS.ui?.mapFocus?.();
    for (const r of W.robots) {
      // Its route, mission and footprint stand out only while its details
      // are showing (see state.detail in app.js).
      const sel = (r.id === s.selected && s.detail !== false) || r.id === s.possessed;
      const dim = focus && !sel && !focus.robots.has(r.id) ? 0.2 : 1;
      const col = (c) => rgba(s.theme === "day" ? darken(c) : c, dim);
      // The footprint's edge is a darker shade of its fill, so a drone's
      // (a light colour) is outlined as clearly as a fixed camera's.
      if (r.alt > 1) foot.push(polygon(GCS.fpv.footprint(r), { color: col(r.color), edge: rgba(darken(r.color, s.theme === "day" ? 0.45 : 0.8), dim), opacity: sel ? 0.2 : 0.08, selected: sel }));
      // Solid and fading with age (routes ahead are dashed), in four pieces.
      if (r.trail.length > 1) {
        const pts = r.trail.concat([[r.x, r.y]]);
        const n = 4;
        const step = Math.ceil(pts.length / n);
        for (let i = 0; i < n; i++) {
          const seg = pts.slice(i * step, (i + 1) * step + 1);
          if (seg.length < 2) continue;
          const k = (i + 1) / n;
          trail.push(line(seg, { color: col(r.color), opacity: (sel ? 0.9 : 0.65) * k }));
        }
      }
      // The whole route of the selected robot, faint.
      const onRoute = ROUTE_MODES.has(r.mode) && r.route;
      const full = onRoute ? r.route : sel && r.mission;
      if (full) {
        const p = full.path;
        paths.push(line(full.loop ? p.concat([p[0]]) : p, { color: col(r.color), opacity: sel ? 0.55 : 0.18 }));
      }
      // Where every robot is going next, solid enough to read at a glance.
      const op = sel ? 1 : 0.6;
      if (r.controller !== s.me) {
        if (onRoute) {
          const ahead = routeAhead(r, 450);
          intents.push(line(ahead, { color: col(r.color), opacity: op }));
          intents.push(chevron(ahead, { color: col(r.color), opacity: op }));
        }
        if (r.mode === "RTL") {
          const home = [[r.x, r.y], [r.home.x, r.home.y]];
          intents.push(line(home, { color: col(r.color), opacity: op }));
          intents.push(chevron(home, { color: col(r.color), opacity: op }));
        }
        if (r.mode === "GUIDED" && r.target) {
          intents.push(line([[r.x, r.y], [r.target.x, r.target.y]], { color: col(r.color), opacity: op }));
          intents.push(line(circlePts(r.target.x, r.target.y, 5, 12).concat([[r.target.x, r.target.y + 5]]), { color: col(r.color), opacity: op }));
        }
        const o = r.mode === "FOLLOW" && W.trackable(r.track);
        if (o) {
          const to = [[r.x, r.y], [o.x, o.y]];
          intents.push(line(to, { color: col(r.color), opacity: op }));
          intents.push(chevron(to, { color: col(r.color), opacity: op }));
        }
        if (r.mode === "ORBIT" && r.orbit) {
          const c = circlePts(r.orbit.x, r.orbit.y, r.orbit.r, 40);
          intents.push(line(c.concat([c[0]]), { color: col(r.color), opacity: op }));
        }
      }
    }
    const areas = [];
    for (const a of W.areas) {
      const props = { selected: a.id === s.selectedArea, covered: !!a.covered, dim: !!focus && a.id !== s.selectedArea && !focus.areas.has(a.id) };
      const g = a.geom;
      if (g.type === "point") {
        const c = circlePts(g.x, g.y, 35, 40);
        areas.push(line(c.concat([c[0]]), { ...props, faint: true }));
        const d = circlePts(g.x, g.y, 6, 16);
        areas.push(line(d.concat([d[0]]), props));
      } else if (g.type === "object") {
        const o = W.trackable(g.ref);
        if (o) {
          const c = circlePts(o.x, o.y, 22, 32);
          areas.push(line(c.concat([c[0]]), props));
        }
      } else if (g.type === "line") areas.push(line(g.closed ? g.pts.concat([g.pts[0]]) : g.pts, props));
      else areas.push(polygon(g.pts, props));
    }
    // A shape being drawn (pick mode for lines and areas).
    const p = s.pick;
    const blocks = [];
    if (p?.kind === "blocks") {
      for (const b of p.blocks) blocks.push(polygon(b.pts, { on: !!b.on }));
      const out = GCS.app.blocksOutline(p.blocks);
      if (out.length > 2) areas.push(line(out.concat([out[0]]), { selected: true, covered: true }));
    }
    if (p && p.kind !== "point" && p.pts.length) {
      let pts = p.cursor && !p.closed ? p.pts.concat([[p.cursor.x, p.cursor.y]]) : p.pts;
      if (p.circle && p.pts.length === 1 && p.cursor) pts = circlePts(p.pts[0][0], p.pts[0][1], Math.max(8, Math.hypot(p.cursor.x - p.pts[0][0], p.cursor.y - p.pts[0][1])), 48);
      if (p.kind === "polygon" && pts.length > 2) areas.push(polygon(pts, { selected: true, covered: true }));
      else areas.push(line(pts, { selected: true, covered: true }));
    }
    const zones = W.zones.map((z) => polygon(z.pts, { name: z.name }));
    return { footprints: fc(foot), trails: fc(trail), paths: fc(paths), intents: fc(intents), areas: fc(areas), zones: fc(zones), blocks: fc(blocks) };
  }

  // A task's two states come from the palette (taskCovered, taskOpen). On the
  // light map the shape on the ground needs a darker version of each to read
  // against the ground, so the same colour is dimmed rather than a second
  // pair being kept by hand.
  const taskPaint = (role, day) => {
    const c = GCS.colors[role];
    return day ? GCS.util.rgb(GCS.util.hex(c).map((v) => v * 0.45)) : c;
  };

  // ---- A map ---------------------------------------------------------------

  // Creates a map in `container`, with a canvas over it for live things.
  // opts.mini: the remote view's minimap (no interaction, fewer labels).
  // ---- Military map symbols -------------------------------------------------
  //
  // Contacts and detections are drawn as the MIL-STD-2525 symbols a TAK user
  // sees for them (milsymbol draws them; window.ms), the same ones the
  // camera view's contact pins use (js/pins.js), so a thing looks the same
  // on the map, in the picture and in ATAK. The codes live in GCS.MIL.
  GCS.MIL = {
    team: "SFGPU-----", // friendly ground unit: the TAK team
    convoy: "SFGPEVA---", // friendly ground vehicle
    person: "SUGPU-----", // unknown, on the ground: a detected person
    vehicle: "SUGPEVC---", // unknown ground vehicle: a detected vehicle
    animal: "SUGP------", // unknown, on the ground, no figure in it: a detected animal
    vessel: "SUSP------", // unknown, on the sea surface: a detected vessel
  };
  let satWarned = false;
  const milCache = new Map();
  // Friendly symbols are filled with our TAK blue rather than the standard's
  // light blue, so that blue says whose a thing is: our robots in the drone
  // colour because we fly them, everything arriving over the TAK bridge in
  // this one because we don't. The other affiliations keep the standard's
  // colours.
  const milColors = () =>
    window.ms.ColorMode("rgb(255,161,255)", GCS.colors.tak, "rgb(255,128,128)", "rgb(170,255,170)", "rgb(255,255,128)");
  // direction: degrees clockwise from up, for the standard's
  // direction-of-movement arrow. faded: a stale detection.
  // 2525 has no icon for an unidentified person: the unknown frame is the same
  // empty quatrefoil whatever the camera saw, so a person reads as nothing more
  // than "something unknown". We draw a small figure inside the frame, in the
  // same black as the standard's own icons, and leave the frame itself alone.
  // The path is in milsymbol's own 200-unit grid; FIGURE_ORIGIN and FIGURE_SPAN
  // are the viewBox it draws into (23.75 23.75 152.5 152.5).
  const FIGURE = "M113,80 A13,13 0 1,1 87,80 A13,13 0 1,1 113,80 Z M83,128 L89,105 Q100,98 111,105 L117,128 Z";
  // The same goes for an animal and a vessel, which the standard draws as
  // the same empty frame as each other: an animal on four legs (heavier and
  // larger for a large one, which is the one worth a second look) and a hull
  // with a tower on it.
  // Two shapes rather than one at two sizes: light on its feet with its head
  // up for the ordinary run of animals, low and heavy for a large one, so
  // the difference survives at the size these are drawn.
  const BEAST = "M64,98 Q64,92 72,92 L110,92 L124,78 L128,70 L133,78 L146,84 L146,90 L134,94 L128,104 L128,128 L118,128 L118,113 L84,113 L84,128 L74,128 L74,110 Q64,108 64,98 Z M66,96 L56,88 L60,84 L70,92 Z";
  const HEAVY = "M60,104 Q60,88 78,86 Q96,80 112,86 L126,84 Q138,82 144,90 L148,98 L144,104 L132,104 L128,110 L128,128 L116,128 L116,116 L88,116 L88,128 L76,128 L76,116 Q60,116 60,104 Z M128,84 L130,76 L136,82 Z";
  const HULL = "M60,100 L140,100 L128,120 L72,120 Z M92,78 L108,78 L108,100 L92,100 Z";
  const INSIDE = { animal: { d: BEAST, k: 0.9 }, big: { d: HEAVY, k: 1.15 }, hull: { d: HULL, k: 1 } };
  function stampInside(canvas, faded, which) {
    const { d, k: grow } = INSIDE[which];
    const c = canvas.getContext("2d");
    const k = canvas.width / FIGURE_SPAN;
    c.save();
    c.setTransform(k, 0, 0, k, -FIGURE_ORIGIN * k, -FIGURE_ORIGIN * k);
    // Grown about the middle of the frame, which is (100, 100) in this grid.
    c.translate(100, 102);
    c.scale(grow, grow);
    c.translate(-100, -106);
    c.globalAlpha = faded ? 0.4 : 1;
    c.fillStyle = "#000000";
    c.fill(new Path2D(d));
    c.restore();
  }
  const [FIGURE_ORIGIN, FIGURE_SPAN] = [23.75, 152.5];
  function stampFigure(canvas, faded) {
    const c = canvas.getContext("2d");
    const k = canvas.width / FIGURE_SPAN;
    c.save();
    c.setTransform(k, 0, 0, k, -FIGURE_ORIGIN * k, -FIGURE_ORIGIN * k);
    c.globalAlpha = faded ? 0.4 : 1;
    c.fillStyle = "#000000";
    c.fill(new Path2D(FIGURE));
    c.restore();
  }

  function milSymbol(sidc, { direction = null, faded = false, inside = null } = {}) {
    const key = `${sidc}|${direction ?? ""}|${faded ? 1 : 0}|${GCS.colors.tak}|${inside ?? ""}`;
    let m = milCache.get(key);
    if (!m) {
      const o = { size: 17, outlineWidth: 3, outlineColor: "#ffffff", colorMode: milColors() };
      if (direction != null) o.direction = direction;
      if (faded) o.fillOpacity = 0.4;
      const sym = new window.ms.Symbol(sidc, o);
      const { width, height } = sym.getSize();
      const a = sym.getAnchor();
      m = { canvas: sym.asCanvas(2), w: width, h: height, ax: a.x, ay: a.y };
      if (sidc === GCS.MIL.person) stampFigure(m.canvas, faded);
      if (inside) stampInside(m.canvas, faded, inside);
      milCache.set(key, m);
    }
    return m;
  }
  const drawMil = (ctx, m, x, y) => ctx.drawImage(m.canvas, x - m.ax, y - m.ay, m.w, m.h);

  // A direction-of-movement arrow, drawn rather than left to the symbol set.
  // The standard's own arrow is a hairline, and at the size these symbols are
  // drawn it disappears into the map: same geometry, thick enough to read.
  function headingArrow(ctx, x, y, a, colour) {
    const R0 = 11;
    const R1 = 30;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    const tip = [x + c * R1, y + sn * R1];
    const neck = [x + c * (R1 - 9), y + sn * (R1 - 9)];
    const side = [-sn * 5.5, c * 5.5];
    for (const pass of [0, 1]) {
      ctx.strokeStyle = pass ? colour : "rgba(8,16,20,0.85)";
      ctx.fillStyle = pass ? colour : "rgba(8,16,20,0.85)";
      ctx.lineWidth = pass ? 3.5 : 7;
      ctx.lineCap = "butt";
      ctx.beginPath();
      ctx.moveTo(x + c * R0, y + sn * R0);
      ctx.lineTo(neck[0], neck[1]);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(tip[0], tip[1]);
      ctx.lineTo(neck[0] + side[0], neck[1] + side[1]);
      ctx.lineTo(neck[0] - side[0], neck[1] - side[1]);
      ctx.closePath();
      if (!pass) {
        ctx.lineJoin = "round";
        ctx.stroke();
      }
      ctx.fill();
    }
    ctx.lineCap = "round";
  }

  function create(container, opts = {}) {
    const map = new maplibregl.Map({
      container,
      style: style(),
      center: ll(60, 0),
      zoom: 15.3,
      pitch: opts.mini ? 0 : 40,
      maxPitch: 80,
      maxZoom: 21,
      interactive: !opts.mini,
      attributionControl: opts.mini ? false : { compact: true },
      keyboard: false,
      doubleClickZoom: false,
      boxZoom: false,
      fadeDuration: 0,
      canvasContextAttributes: { antialias: true },
    });
    if (!opts.mini) {
      map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
      // MapLibre's compass button only ever resets to north-up and flat, so
      // once the map is flat there's no button back to 3D. Make it a toggle:
      // already flat and north-up, a click tilts the map again.
      const compass = container.querySelector(".maplibregl-ctrl-compass");
      if (compass) {
        compass.title = "Flat map (2D) / tilted map (3D)";
        compass.setAttribute("aria-label", compass.title);
        compass.addEventListener(
          "click",
          (e) => {
            if (map.getPitch() > 5 || Math.abs(map.getBearing()) > 1) return;
            e.stopImmediatePropagation();
            map.easeTo({ pitch: 55, duration: 600 });
          },
          true,
        );
      }
      map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");
    }
    const overlay = document.createElement("canvas");
    overlay.className = "map-overlay";
    container.append(overlay);

    let loaded = false;
    let theme = "dark";
    function applyTheme() {
      const t = THEMES[theme];
      map.setPaintProperty("background", "background-color", t.background);
      const groundColor = ["match", ["get", "kind"], ...Object.entries(t.ground).flat(), "#888"];
      map.setPaintProperty("ground", "fill-color", groundColor);
      map.setPaintProperty("hill", "fill-color", groundColor);
      map.setPaintProperty("hillshade", "hillshade-shadow-color", t.shade);
      map.setPaintProperty("trees", "fill-extrusion-color", t.trees);
      const [b0, b1, b2, b3] = t.buildings;
      const day = theme === "day";
      map.setPaintProperty("area-line", "line-color", ["case", ["get", "covered"], taskPaint("taskCovered", day), taskPaint("taskOpen", day)]);
      map.setPaintProperty("area-line", "line-width", ["case", ["get", "selected"], day ? 4 : 3, day ? 3 : 2]);
      map.setPaintProperty("area-fill", "fill-color", taskPaint("taskCovered", day));
      map.setPaintProperty("intents", "line-width", day ? 2.4 : 1.8);
      map.setPaintProperty("trails", "line-width", day ? 3 : 2.4);
      map.setPaintProperty("buildings", "fill-extrusion-color", ["match", ["get", "tone"], 0, b0, 1, b1, 2, b2, b3]);
    }
    let pendingLayers = null;
    // Satellite imagery comes from Esri over the network, and some places
    // this page gets opened cannot reach that host. Failing silently leaves
    // the imagery base looking broken, so it says so once instead. Once in
    // total, not once per map: the mini map is a second one.
    map.on("error", (e) => {
      const url = e?.error?.url ?? e?.sourceId ?? "";
      const sat = e?.sourceId === "satellite" || String(url).includes("arcgisonline");
      if (!sat || satWarned) return;
      satWarned = true;
      GCS.ui?.toast?.("Satellite imagery didn't load: the tiles come from Esri over the network and this page can't reach it. The mock world base still works.", "warn");
    });

    map.on("load", () => {
      loaded = true;
      if (theme !== "dark") applyTheme();
      if (pendingLayers) api.setLayers(pendingLayers.layers, pendingLayers.base);
    });

    const project = (x, y) => map.project(ll(x, y));

    let liveT = 0;
    function update(s, dt) {
      liveT += dt;
      if (loaded && liveT > 0.12) {
        liveT = 0;
        const d = liveData(s);
        for (const id of Object.keys(d)) map.getSource(id)?.setData(d[id]);
      }
      const { ctx, w, h } = GCS.util.fit(overlay);
      ctx.clearRect(0, 0, w, h);
      drawLive(ctx, w, h, s, opts.mini);
      return { ctx, w, h };
    }

    // ---- Live things, drawn over the map each frame ----

    // Everything that writes words on the map books its space first. Each sort
    // of label used to place itself and know nothing of the others, so a
    // robot's card, a contact's name and the mesh readout could land on the
    // same few pixels and smear together, which happens most when a drone is
    // right over what it is following: exactly when you are reading. Whoever
    // draws first keeps its place; the next one drops below it. Cleared at
    // the top of each frame.
    const booked = [];
    const bookSpace = (x, y, bw, bh, tries = 6) => {
      const hit = (yy) => booked.find((q) => x < q.x + q.w + 4 && q.x < x + bw + 4 && yy < q.y + q.h + 2 && q.y < yy + bh + 2);
      let yy = y;
      for (let i = 0, q; i < tries && (q = hit(yy)); i++) yy = q.y + q.h + 2;
      booked.push({ x, y: yy, w: bw, h: bh });
      return yy;
    };

    function drawLive(ctx, w, h, s, mini) {
      const pitch = map.getPitch() * D2R;
      const P = (x, y) => project(x, y);

      booked.length = 0;
      const night = s.theme !== "day";

      // Home.
      {
        const p = P(W.home.x, W.home.y);
        ctx.strokeStyle = "rgba(255,255,255,0.75)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, mini ? 7 : 11, 0, Math.PI * 2);
        ctx.stroke();
        label(ctx, "H", p.x, p.y + 4, { align: "center", size: mini ? 9 : 12, weight: 700 });
      }

      // Alert pulses where they happened.
      for (const a of W.alerts) {
        if (a.acked || !a.where || W.t - a.t > 8) continue;
        const p = P(a.where.x, a.where.y);
        const k = ((W.t - a.t) % 1.6) / 1.6;
        const c = a.level === "crit" ? "255,93,93" : a.level === "warn" ? "255,181,71" : "255,225,77";
        ctx.strokeStyle = `rgba(${c},${1 - k})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 12 + k * 40, 0, Math.PI * 2);
        ctx.stroke();
      }

      // What plant-health surveys have read, as it comes in: a square per
      // 12 m of ground, coloured by the reading. Drawn under everything
      // else here because it is the ground, not a thing on it.
      if (s.layers.health && W.health.size) {
        const h = W.HEALTH_CELL / 2;
        for (const c of W.health.values()) {
          const a = P(c.x - h, c.y - h);
          const b = P(c.x + h, c.y - h);
          const d = P(c.x + h, c.y + h);
          const e = P(c.x - h, c.y + h);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.lineTo(d.x, d.y);
          ctx.lineTo(e.x, e.y);
          ctx.closePath();
          ctx.fillStyle = W.healthColour(c.v);
          ctx.fill();
        }
      }

      // Where the mesh has failed. One mark per place rather than per
      // outage: the same spot goes again every lap, and twenty marks on top
      // of each other say less than one that says twenty. Clustered on a
      // 25 m grid, sized by how many, labelled past the second.
      if (s.layers.dropouts && W.dropouts.length) {
        const cells = new Map();
        for (const d of W.dropouts) {
          const k = `${Math.round(d.x / 25)},${Math.round(d.y / 25)}`;
          const c = cells.get(k) ?? { x: 0, y: 0, n: 0, worst: 0, open: false };
          c.x += d.x;
          c.y += d.y;
          c.n++;
          c.worst = Math.max(c.worst, (d.until ?? W.t) - d.t);
          if (d.until == null) c.open = true;
          cells.set(k, c);
        }
        for (const c of cells.values()) {
          const p = P(c.x / c.n, c.y / c.n);
          const rad = Math.min(26, 7 + Math.sqrt(c.n) * 4 + Math.min(8, c.worst / 4));
          ctx.beginPath();
          ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
          ctx.fillStyle = c.open ? "rgba(255,93,93,0.3)" : "rgba(255,181,71,0.16)";
          ctx.fill();
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = c.open ? "rgba(255,93,93,0.95)" : "rgba(255,181,71,0.75)";
          ctx.stroke();
          ctx.setLineDash([]);
          if (c.n > 1 && !mini) label(ctx, String(c.n), p.x, p.y + 4, { align: "center", size: 11, weight: 700, color: "#ffe7c2" });
        }
      }

      // Task badges: what it is, who's on it, whether it's covered.
      areasOnScreen = [];
      const focus = !mini && GCS.ui.mapFocus();
      for (const a of s.layers.tasks ? W.areas : []) {
        const at = badgeAt(a);
        const p = P(at.x, at.y);
        p.y += badgeDrop(a);
        const sel = a.id === s.selectedArea;
        ctx.globalAlpha = focus && !sel && !focus.areas.has(a.id) ? 0.25 : 1;
        if (mini) {
          dot(ctx, p.x, p.y, 4, taskColour(a, night));
          continue;
        }
        // Task labels off (Layers): just its icon, still clickable. The
        // selected task keeps its badge.
        if (!s.layers.tasklabels && !sel) {
          // A point or a line hangs its symbol below the spot; an area's
          // symbol sits on the edge it was placed on, or the drop pushes it
          // back towards the middle of the ground the task covers.
          const dy = a.geom.type === "area" ? 0 : 23;
          taskGlyph(ctx, a.kind, p.x, p.y + dy, taskColour(a, night));
          coverArc(ctx, p.x, p.y + dy, W.coverProgress(a));
          areasOnScreen.push({ a, x: p.x - 11, y: p.y + dy - 11, w: 22, h: 22 });
          continue;
        }
        const t1 = `${a.id} · ${a.name}`;
        const t2 = a.status;
        ctx.font = "600 11px system-ui, sans-serif";
        const w1 = ctx.measureText(t1).width;
        ctx.font = "500 10px ui-monospace, monospace";
        const w2 = ctx.measureText(t2).width;
        const bw = Math.max(w1, w2) + 30;
        const bx = p.x - bw / 2;
        const by = bookSpace(p.x - bw / 2, p.y + 12, bw, 30);
        ctx.fillStyle = sel ? "rgba(8,30,24,0.95)" : "rgba(8,22,18,0.8)";
        ctx.strokeStyle = taskColour(a, night);
        ctx.lineWidth = sel ? 2 : 1;
        ctx.fillRect(bx, by, bw, 30);
        const prog = W.coverProgress(a);
        if (prog != null) {
          ctx.fillStyle = GCS.colors.taskOpen;
          ctx.fillRect(bx, by + 27, bw, 3);
          ctx.fillStyle = GCS.colors.taskCovered;
          ctx.fillRect(bx, by + 27, bw * prog, 3);
        }
        ctx.strokeRect(bx, by, bw, 30);
        label(ctx, KIND_ICON[a.kind], bx + 11, by + 19, { size: 13, align: "center", color: GCS.colors.taskCovered, outline: false });
        label(ctx, t1, bx + 22, by + 13, { size: 11, weight: 600, font: "system-ui, sans-serif", outline: false });
        label(ctx, t2, bx + 22, by + 25, { size: 10, color: a.covered ? "#a8e8d0" : GCS.colors.taskOpen, outline: false });
        areasOnScreen.push({ a, x: bx, y: by, w: bw, h: 30 });
      }
      ctx.globalAlpha = 1;

      // The selected task's shape, editable: drag a vertex, drag a midpoint
      // to add one, right-click a vertex to delete it.
      handlesOnScreen = [];
      const ed = !mini && s.layers.tasks && s.mode === "overview" && !s.pick && W.area(s.selectedArea);
      if (ed) {
        for (const hd of handlesOf(ed)) {
          const p = P(hd.x, hd.y);
          handlesOnScreen.push({ ...hd, sx: p.x, sy: p.y });
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = "#062a20";
          if (hd.mid) {
            ctx.fillStyle = "rgba(124,240,192,0.55)";
            ctx.beginPath();
            ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          } else {
            ctx.fillStyle = hd === s.dragHandle ? GCS.colors.taskCovered : "#ffffff";
            ctx.fillRect(p.x - 5, p.y - 5, 10, 10);
            ctx.strokeRect(p.x - 5, p.y - 5, 10, 10);
          }
        }
      }

      // Robots, far to near so nearer labels sit on top; selected last.
      // Drones and fixed cameras can each be hidden (Layers); the one you've
      // selected or are remoted into always shows.
      const shown = (r) => r.id === s.selected || r.id === s.possessed || (r.kind === "ptz" ? s.layers.cameras : s.layers.drones);
      const items = W.robots.filter(shown).map((r) => {
        const g = P(r.x, r.y);
        // Metres to pixels here, for the height stem.
        const e = P(r.x + 1, r.y);
        const ppm = Math.hypot(e.x - g.x, e.y - g.y);
        const lift = r.alt * ppm * Math.sin(pitch);
        return { r, g, top: { x: g.x, y: g.y - lift } };
      });
      items.sort((a, b) => a.g.y - b.g.y || (a.r.id === s.selected) - (b.r.id === s.selected));
      if (!mini && s.layers.mesh) drawMesh(ctx, items, s);
      for (const it of items) {
        const sel = it.r.id === s.selected || it.r.id === s.possessed;
        ctx.globalAlpha = focus && !sel && !focus.robots.has(it.r.id) ? 0.15 : 1;
        drawRobot(ctx, it, s, mini);
      }
      ctx.globalAlpha = 1;
      robotsOnScreen = items;

      // Contacts you can click: TAK team members and the convoy. Drawn over
      // the robots, so an escort overhead doesn't hide what it's escorting.
      if (!mini) contactsOnScreen = [];
      const contactLabels = [];
      const ringSel = (ref, p) => {
        if (mini) return;
        contactsOnScreen.push({ ref, x: p.x, y: p.y });
        if (s.selectedTarget !== ref) return;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 15, 0, Math.PI * 2);
        ctx.stroke();
      };
      // The TAK team: a circle in the team's colour with the member's role
      // letter in it, the way ATAK draws other TAK users (a 2525 unit frame
      // would say what kind of unit they are, which we don't know). People
      // standing on the same spot share one circle with a count on its
      // corner, and their names stack beside it.
      const leads = [];
      for (const t of s.layers.tak ? W.tak : []) {
        const p = P(t.x, t.y);
        ringSel(t.id, p);
        if (mini) {
          dot(ctx, p.x, p.y, 3.5, GCS.colors.tak);
          continue;
        }
        const lead = leads.find((l) => Math.hypot(l.p.x - p.x, l.p.y - p.y) < 10);
        if (lead) lead.n++;
        else leads.push({ p, n: 1, t });
        if (W.takAge(t) > 3) (lead ?? leads[leads.length - 1]).stale = true;
        const at = (lead ?? leads[leads.length - 1]).p;
        const age = W.takAge(t);
        contactLabels.push({ s: (t.role ? `${t.id} ${t.role}` : t.id) + (age > 3 ? ` · no GPS ${Math.round(age)} s` : ""), x: at.x + 15, y: at.y - 5 });
      }
      for (const { p, n, t, stale } of leads) {
        const r = 10;
        // One blue for everything from TAK. ATAK colours a teammate's circle
        // by their team; with one team in the simulator there is nothing to
        // tell apart, and this way the colour panel reaches it.
        const c = GCS.colors.tak;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 1.5, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = c;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = "rgba(11,20,24,0.75)";
        ctx.stroke();
        if (t.role) label(ctx, t.role, p.x, p.y + 4, { size: t.role.length > 2 ? 9 : 11, weight: 800, align: "center", color: GCS.util.inkOn(c), outline: false });
        if (stale) {
          // No GPS fix: struck through, as ATAK draws it.
          ctx.save();
          ctx.lineCap = "round";
          for (const [w2, col] of [[5, "#ffffff"], [2.5, "#0b1418"]]) {
            ctx.lineWidth = w2;
            ctx.strokeStyle = col;
            ctx.beginPath();
            ctx.moveTo(p.x - r - 2, p.y + r + 2);
            ctx.lineTo(p.x + r + 2, p.y - r - 2);
            ctx.stroke();
          }
          ctx.restore();
        }
        if (n > 1) {
          // On the far corner from the names.
          const bx = p.x - r + 1;
          const by = p.y - r + 1;
          ctx.beginPath();
          ctx.arc(bx, by, 6.5, 0, Math.PI * 2);
          ctx.fillStyle = "#ffffff";
          ctx.fill();
          ctx.lineWidth = 1;
          ctx.strokeStyle = "rgba(11,20,24,0.8)";
          ctx.stroke();
          label(ctx, String(n), bx, by + 3.5, { size: 10, weight: 700, align: "center", color: "#10242b", outline: false });
        }
      }
      // The convoy: the friendly ground vehicle symbol, with an arrow for the
      // way it's driving. The angle is measured on screen, from a point ahead
      // of it projected the same way, so it matches the view rather than true
      // north: the map is pitched, and a bearing drawn flat would be wrong by
      // the pitch. The probe is long because a few metres project to two or
      // three pixels and an angle taken from that jitters.
      for (const car of s.layers.tak ? W.cars : []) {
        const p = P(car.x, car.y);
        ringSel(car.id, p);
        if (mini) {
          dot(ctx, p.x, p.y, 3.5, GCS.colors.tak);
          continue;
        }
        const ahead = P(car.x + Math.sin(car.hdg) * 30, car.y + Math.cos(car.hdg) * 30);
        const aim = Math.atan2(ahead.y - p.y, ahead.x - p.x);
        headingArrow(ctx, p.x, p.y, aim, GCS.colors.tak);
        drawMil(ctx, milSymbol(GCS.MIL.convoy), p.x, p.y);
        // The name goes on whichever side the arrow isn't: it used to sit at
        // a fixed offset to the right and spent every eastbound leg lying
        // across the heading, which is the one thing the arrow is there to
        // show. Below the symbol when the arrow is level, so the two never
        // share a line.
        const right = Math.cos(aim) < 0.25;
        const level = Math.abs(Math.sin(aim)) < 0.4;
        contactLabels.push({
          s: "CONVOY",
          x: p.x + (right ? 17 : -17),
          y: p.y + (level ? 22 : -5),
          align: right ? "left" : "right",
        });
      }
      // Names go on after all the icons, and stack: where one would land on
      // another (two of a team standing together), it drops a line, so you
      // read both instead of a smear.
      ctx.font = "700 11px ui-monospace, monospace";
      for (const l of contactLabels) {
        const lw = ctx.measureText(l.s).width;
        const align = l.align ?? "left";
        // Book the space the text will actually cover, which is to the left
        // of the anchor when the text ends there.
        const y = bookSpace(align === "right" ? l.x - lw : l.x, l.y - 9, lw, 12) + 9;
        label(ctx, l.s, l.x, y, { size: 11, weight: 700, color: "#ffffff", align });
      }


      // Detections and markers go on last, over the robots and their
      // thumbnails: they're what the operator is looking for.
      marksOnScreen = [];
      // Markers, people and vehicles each have their own layer toggle.
      // Except whatever a task is on: with the detection layers off to
      // begin with, an aircraft following somebody would otherwise be
      // following nothing you could see.
      const tasked = new Set(W.areas.filter((a) => a.geom.type === "object").map((a) => a.geom.ref));
      const markShown = (m) => tasked.has(m.id) || (W.isDetection(m) ? (m.kind === "Vessel" ? true : m.kind === "Vehicle" ? s.layers.vehicles : s.layers.people) : s.layers.markers);
      const selMark = !mini && W.mark(s.selectedMark);
      if (selMark && markShown(selMark)) {
        const p = P(selMark.x, selMark.y - 0);
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y - (W.isDetection(selMark) ? 0 : 8), 15, 0, Math.PI * 2);
        ctx.stroke();
      }
      // People seen together are one mark that says how many: two symbols
      // on top of each other read as one person. Together is within 12 m
      // and both seen lately.
      const together = new Map();
      if (!mini) {
        const fresh = W.detections.filter((d) => d.kind === "Person" && W.t - d.t <= W.DET_FADE);
        for (const d of fresh) {
          if (together.has(d.id)) continue;
          const g = fresh.filter((e) => e === d || (!together.has(e.id) && Math.hypot(e.x - d.x, e.y - d.y) < 12));
          if (g.length < 2) continue;
          const at = { x: g.reduce((n, e) => n + e.x, 0) / g.length, y: g.reduce((n, e) => n + e.y, 0) / g.length };
          // The selected one, if any, is the one drawn: its picture and its
          // label hang off it.
          // The others count whether or not their own marks are showing:
          // with the people layer off, the one being followed is the only
          // mark there is, and it still has somebody with it.
          const lead = g.find((e) => e.id === s.selectedMark && markShown(e)) ?? g.find(markShown) ?? d;
          for (const e of g) together.set(e.id, { lead: e === lead, n: g.length, at });
        }
      }
      for (const d of W.detections) {
        if (!markShown(d)) continue;
        const grp = together.get(d.id);
        const p = grp ? P(grp.at.x, grp.at.y) : P(d.x, d.y);
        marksOnScreen.push({ m: d, x: p.x, y: p.y });
        if (grp && !grp.lead) continue;
        const stale = W.t - d.t > W.DET_FADE;
        // Nobody has seen them for a while and somebody is looking: where
        // they are is a circle around the last sighting, growing at walking
        // pace, not the point the mark is drawn at. Only for a subject being
        // followed or selected, or every stale mark would wear one.
        const hunted = W.robots.some((r) => r.track === d.id) || d.id === s.selectedMark;
        const lost = hunted ? W.lostRadius(d) : 0;
        if (!mini && lost > 0) {
          ctx.save();
          ctx.setLineDash([7, 6]);
          ctx.strokeStyle = GCS.colors.detection;
          ctx.globalAlpha = 0.55;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          circlePts(d.x, d.y, lost, 48).forEach(([cx, cy], i) => {
            const q = P(cx, cy);
            i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y);
          });
          ctx.closePath();
          ctx.stroke();
          ctx.restore();
        }
        if (mini) {
          const k = 6;
          ctx.fillStyle = stale ? "#8b8b8b" : GCS.colors.detection;
          ctx.strokeStyle = "#000";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y - k);
          ctx.lineTo(p.x + k, p.y);
          ctx.lineTo(p.x, p.y + k);
          ctx.lineTo(p.x - k, p.y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else {
          // Unknown, on the ground: a person, or a vehicle. Faded once
          // it's stale. (It was a yellow diamond with a question mark.)
          drawMil(ctx, milSymbol(d.kind === "Vessel" ? GCS.MIL.vessel : d.kind === "Vehicle" ? GCS.MIL.vehicle : d.kind === "Animal" ? GCS.MIL.animal : GCS.MIL.person, { faded: stale, inside: d.kind === "Vessel" ? "hull" : d.kind === "Animal" ? (d.big ? "big" : "animal") : null }), p.x, p.y);
          if (grp) {
            // How many, on the symbol's shoulder.
            const t = String(grp.n);
            ctx.font = "700 12px system-ui, sans-serif";
            const w = Math.max(17, ctx.measureText(t).width + 8);
            // Low on the right: an aircraft following them sits above.
            const [bx, by] = [p.x + 6, p.y + 3];
            ctx.fillStyle = "#1b1f23";
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.roundRect(bx, by, w, 17, 8.5);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = GCS.colors.detection;
            ctx.textAlign = "center";
            ctx.fillText(t, bx + w / 2, by + 13);
            ctx.textAlign = "start";
          }
        }
        if (!mini) {
          if (s.layers.detlabels || d.id === s.selectedMark) {
            // A mark that stopped moving looks live unless it says otherwise.
            const age = W.t - d.t;
            const what = grp ? `${grp.n} people` : d.big ? "Large animal" : d.kind;
            const t = stale || lost > 0 ? `${what}, last seen ${age < 90 ? `${Math.round(age)} s` : `${Math.round(age / 60)} min`} ago` : `${what}, seen by ${d.by}`;
            ctx.font = "11px system-ui, sans-serif";
            const ly = bookSpace(p.x + 17, p.y - 15, ctx.measureText(t).width, 12) + 9;
            label(ctx, t, p.x + 17, ly, { size: 11, font: "system-ui, sans-serif", color: stale || lost > 0 ? "#9aa" : GCS.colors.detection });
          }
          // The snapshot, when it's the one selected.
          if (d.id === s.selectedMark && d.snapImg?.complete) {
            const S = 96;
            const x = p.x + 12;
            const y = p.y - S - 16;
            ctx.drawImage(d.snapImg, x, y, S, S);
            ctx.strokeStyle = GCS.colors.detection;
            ctx.lineWidth = 2;
            ctx.strokeRect(x, y, S, S);
          }
        }
      }
      for (const m of s.layers.markers ? W.markers : []) {
        const p = P(m.x, m.y);
        marksOnScreen.push({ m, x: p.x, y: p.y - 8 });
        ctx.fillStyle = GCS.colors.marker;
        ctx.strokeStyle = "#000";
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - 6, p.y - 14);
        ctx.lineTo(p.x + 6, p.y - 14);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        if (!mini) label(ctx, m.label, p.x + 8, p.y - 10, { size: 10, color: GCS.colors.marker });
      }

      // Hidden robots are still out there: say so on the map.
      if (!mini) {
        const nd = s.layers.drones ? 0 : W.robots.filter((r) => r.kind === "mu").length;
        const nc = s.layers.cameras ? 0 : W.robots.filter((r) => r.kind === "ptz").length;
        const note = [nd && `${nd} drones hidden`, nc && `${nc} cameras hidden`].filter(Boolean).join(" · ");
        if (note) {
          ctx.font = "600 13px ui-sans-serif, system-ui, sans-serif";
          const tw = ctx.measureText(note).width;
          const x = (w - tw) / 2;
          ctx.fillStyle = "rgba(20,24,28,0.85)";
          ctx.beginPath();
          ctx.roundRect(x - 12, 10, tw + 24, 28, 6);
          ctx.fill();
          ctx.fillStyle = "#ffb547";
          ctx.textAlign = "left";
          ctx.fillText(note, x, 29);
        }
      }
    }

    // Mesh links between the radios (in the air, at the top of the stems).
    // Colour is link quality; width is how many routes lean on it. Links no
    // route uses are faint. The selected robot's route is labelled per hop.
    function drawMesh(ctx, items, s) {
      const at = new Map(items.map((it) => [it.r.id, it.top]));
      const sel = s.detail !== false ? W.robot(s.selected) : null;
      const route = sel?.mesh;
      const onRoute = new Set(route ? route.hops : []);
      const qc = (q, a) => (q >= 0.65 ? `rgba(70,210,120,${a})` : q >= 0.4 ? `rgba(255,181,71,${a})` : `rgba(255,93,93,${a})`);
      for (const e of W.mesh.edges) {
        const A = at.get(e.a);
        const B = at.get(e.b);
        if (!A || !B) continue;
        const mine = onRoute.has(e);
        if (!e.load && !mine) {
          if (!sel || (e.a !== sel.id && e.b !== sel.id)) continue;
        }
        ctx.strokeStyle = qc(e.q, e.load || mine ? (mine ? 0.95 : 0.7) : 0.3);
        ctx.lineWidth = mine ? 3.5 : e.load ? 1.5 + Math.min(e.load, 4) * 0.8 : 1;
        ctx.setLineDash(e.load || mine ? [] : [3, 4]);
        ctx.beginPath();
        ctx.moveTo(A.x, A.y);
        ctx.lineTo(B.x, B.y);
        ctx.stroke();
        ctx.setLineDash([]);
        if (mine) {
          const mx = (A.x + B.x) / 2;
          const my = (A.y + B.y) / 2;
          const t = `${Math.round(e.q * 100)}% · ${e.rate} Mb/s`;
          ctx.font = "600 10px ui-monospace, monospace";
          const w = ctx.measureText(t).width + 8;
          const ly = bookSpace(mx - w / 2, my - 8, w, 15);
          ctx.fillStyle = "rgba(10,14,18,0.85)";
          ctx.fillRect(mx - w / 2, ly, w, 15);
          label(ctx, t, mx, ly + 11, { size: 10, weight: 600, align: "center", color: qc(e.q, 1), outline: false });
        }
      }
      // Gateways: the camera masts, wired to the GCS.
      for (const it of items) {
        if (!W.isGateway(it.r)) continue;
        const { x, y } = it.top;
        ctx.strokeStyle = "rgba(120,200,255,0.9)";
        ctx.lineWidth = 1.5;
        for (const rad of [9, 14]) {
          ctx.beginPath();
          ctx.arc(x, y, rad, -Math.PI * 0.8, -Math.PI * 0.2);
          ctx.stroke();
        }
      }
      // The selected drone's route, end to end.
      if (route && sel.kind === "mu") {
        const A = at.get(sel.id);
        const t = `${route.hops.length} hop${route.hops.length > 1 ? "s" : ""} → ${route.gateway} · ${route.mbps.toFixed(1)} Mb/s`;
        ctx.font = "600 10px ui-monospace, monospace";
        const ry = bookSpace(A.x + 14, A.y + 26, ctx.measureText(t).width, 12) + 8;
        label(ctx, t, A.x + 14, ry, { size: 10, weight: 600, color: qc(route.mbps / 12, 1) });
      } else if (sel && sel.kind === "mu" && !route) {
        const A = at.get(sel.id);
        ctx.font = "700 10px ui-monospace, monospace";
        const ry = bookSpace(A.x + 14, A.y + 26, ctx.measureText("NO MESH ROUTE").width, 12) + 8;
        label(ctx, "NO MESH ROUTE", A.x + 14, ry, { size: 10, weight: 700, color: "#ff5d5d" });
      }
    }

    function drawRobot(ctx, { r, g, top }, s, mini) {
      const sel = r.id === s.selected || r.id === s.possessed;
      const full = statusFull(r);
      const st = full.level;
      r[mini ? "_mini" : "_screen"] = top;

      // Stem and ground shadow.
      if (top.y < g.y - 2) {
        ctx.strokeStyle = rgb(hex(r.color), 0.6);
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(g.x, g.y);
        ctx.lineTo(top.x, top.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(0,0,0,0.45)";
        ctx.beginPath();
        ctx.ellipse(g.x, g.y, 5, 2.5, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // Heading, as drawn on screen: towards a point 20 m ahead.
      const a = project(r.x + Math.sin(r.hdg) * 20, r.y + Math.cos(r.hdg) * 20);
      const ang = Math.atan2(a.x - g.x, -(a.y - g.y));
      // Numbered arrows are bigger, to hold the number.
      const numbered = !mini && W.colorScheme === "one";
      const landed = r.kind === "mu" && r.alt < 0.2;
      const size = mini ? 7 : numbered ? 14 : 10;
      // The selected robot: a soft glow behind its icon, dots and all.
      if (sel && !mini) {
        const c = hex(GCS.colors.selected);
        const R = size + 20;
        const glow = ctx.createRadialGradient(top.x, top.y, size * 0.5, top.x, top.y, R);
        glow.addColorStop(0, rgb(c, 0.95));
        glow.addColorStop(0.45, rgb(c, 0.7));
        glow.addColorStop(1, rgb(c, 0));
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(top.x, top.y, R, 0, Math.PI * 2);
        ctx.fill();
      }
      if (!mini && s.group.has(r.id)) {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(top.x, top.y, size + 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.save();
      ctx.translate(top.x, top.y);
      ctx.rotate(ang);
      ctx.beginPath();
      if (r.kind === "ptz") {
        // A camera: a disc with a view cone towards where it looks, as on
        // a security plan, so it can't be taken for a drone's arrow. With
        // camera footprints showing, the footprint says where it looks, so
        // the cone would be a second wedge inside it: just a small tick.
        ctx.moveTo(0, 0);
        if (s.layers.footprints && !mini) {
          ctx.lineTo(-size * 0.28, -size * 1.25);
          ctx.lineTo(size * 0.28, -size * 1.25);
        } else {
          ctx.arc(0, 0, size * 2.1, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5);
        }
        ctx.closePath();
        ctx.fillStyle = rgb(hex(r.color), s.layers.footprints && !mini ? 1 : 0.5);
        ctx.fill();
        ctx.lineWidth = 0.75;
        ctx.strokeStyle = "rgba(11,20,24,0.4)";
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.8, 0, Math.PI * 2);
      } else {
        ctx.moveTo(0, -size);
        ctx.lineTo(size * 0.72, size * 0.75);
        // A shallower notch when numbered, to leave room for it.
        ctx.lineTo(0, size * (numbered ? 0.58 : 0.35));
        ctx.lineTo(-size * 0.72, size * 0.75);
        ctx.closePath();
      }
      // Outside in: one thin black line round the whole thing, then the
      // coloured outline (if it has one) straight against the fill. The
      // strokes go down first and the fill over them, so only their outer
      // halves show and nothing black sits between colour and fill.
      const oc = !landed && outlineOf(r);
      const band = oc ? 2.75 : 0; // the coloured outline's width
      const edge = 0.75; // the dark line's width; soft, not solid black
      ctx.lineJoin = "round";
      ctx.lineWidth = 2 * (band + edge);
      ctx.strokeStyle = "rgba(11,20,24,0.5)";
      ctx.stroke();
      if (oc) {
        ctx.lineWidth = 2 * band;
        ctx.strokeStyle = oc;
        ctx.stroke();
      }
      ctx.fillStyle = landed ? GCS.colors.landed : r.color;
      ctx.fill();
      // A little dot tucked behind the icon, turning with it, only when
      // something's wrong: orange for a warning, red for critical (a low
      // battery, a weak link, an alert nobody has acknowledged).
      if (!mini) {
        const dots = [];
        if (st !== "ok") dots.push(STATUS[st]);
        const back = (r.kind === "ptz" ? size * 0.8 : size * 0.75) + 6;
        dots.forEach((c, i) => {
          const x = (i - (dots.length - 1) / 2) * 9;
          if (full.cause === "other") {
            ctx.beginPath();
            ctx.arc(x, back, 3.5, 0, Math.PI * 2);
            ctx.fillStyle = c;
            ctx.fill();
            return;
          }
          // A battery or a struck-out signal instead of the dot, so the map
          // says which without a hover. Still behind the icon and turning
          // with it for where it sits, but drawn upright so it can be read.
          ctx.save();
          ctx.translate(x, back + 2);
          ctx.rotate(-ang);
          ctx.lineJoin = "round";
          ctx.lineCap = "round";
          const ink = "rgba(11,20,24,0.9)";
          if (full.cause === "battery") {
            // An almost empty cell: outline, nub, one sliver of charge.
            ctx.fillStyle = ink;
            ctx.fillRect(-7.5, -4.5, 15, 9);
            ctx.fillRect(6.5, -2, 2.5, 4);
            ctx.fillStyle = c;
            ctx.fillRect(-6, -3, 12, 6);
            ctx.fillRect(6.5, -1, 1.5, 2);
            ctx.fillStyle = ink;
            ctx.fillRect(-2.5, -1.75, 7.25, 3.5);
          } else {
            // Signal bars: one lit of three for a weak link, all three with
            // a stroke through them for none.
            const bars = [[-5.5, 3], [-1.5, 6], [2.5, 9]];
            ctx.fillStyle = ink;
            for (const [bx, h] of bars) ctx.fillRect(bx - 1, 4.5 - h - 1, 5, h + 2);
            bars.forEach(([bx, h], n) => {
              ctx.fillStyle = full.cause === "weak" && n > 0 ? "rgba(233,238,242,0.35)" : c;
              ctx.fillRect(bx, 4.5 - h, 3, h);
            });
            if (full.cause === "weak") return void ctx.restore();
            ctx.strokeStyle = ink;
            ctx.lineWidth = 4;
            ctx.beginPath();
            ctx.moveTo(-6.5, -4.5);
            ctx.lineTo(6.5, 4.5);
            ctx.stroke();
            ctx.strokeStyle = c;
            ctx.lineWidth = 1.75;
            ctx.stroke();
          }
          ctx.restore();
        });
      }
      ctx.restore();
      if (mini) return;

      // One colour for all: its number (as in the Robots list) says which,
      // written on the arrow itself, upright whichever way it points.
      if (numbered) {
        const d = r.kind === "ptz" ? 0 : size * 0.18;
        const n = String(r.num);
        label(ctx, n, top.x - Math.sin(ang) * d, top.y + Math.cos(ang) * d + 4, {
          size: n.length > 1 ? 10 : 12,
          weight: 800,
          align: "center",
          font: "system-ui, sans-serif",
          color: GCS.util.inkOn(landed ? GCS.colors.landed : r.color),
          outline: false,
        });
      }

      // Label card, with the camera thumbnail above it.
      const lx = top.x + 16;
      let ly = top.y - 14;
      if (s.layers.thumbs && r.thumb && r.alt > 0.5) {
        const dpr = window.devicePixelRatio || 1;
        const tw = r.thumb.width / dpr;
        const th = r.thumb.height / dpr;
        const ty = top.y - th - 6;
        ctx.fillStyle = "#000";
        ctx.fillRect(lx - 1, ty - 1, tw + 2, th + 2);
        ctx.drawImage(r.thumb, lx, ty, tw, th);
        ctx.strokeStyle = sel ? r.color : "rgba(255,255,255,0.25)";
        ctx.lineWidth = 1;
        ctx.strokeRect(lx - 0.5, ty - 0.5, tw + 1, th + 1);
        ly = top.y - 4;
      }
      // Labels off (Layers): just the arrow; its outline already says if
      // something's wrong. The selected robot keeps its card.
      if (!s.layers.labels && !(sel && (s.detail !== false || r.id === s.possessed))) return;
      const other = r.controller && r.controller !== s.me;
      const t1 = r.area ? `${r.name}  ${r.area}` : r.name;
      const t2 =
        r.kind === "ptz"
          ? `${other ? r.controller : r.mode} · ${r.zoom.toFixed(1)}×`
          : `${other ? r.controller : r.role ? r.role.toUpperCase() : r.mode} · ${Math.round(r.battery)}% · ${Math.round(r.alt)} m`;
      ctx.font = "600 12px system-ui, sans-serif";
      const w1 = ctx.measureText(t1).width;
      ctx.font = "500 10px ui-monospace, monospace";
      const w2 = ctx.measureText(t2).width;
      const bw = Math.max(w1, w2) + 14;
      ly = bookSpace(lx, ly, bw, 30);
      ctx.fillStyle = sel ? "rgba(10,14,18,0.92)" : "rgba(10,14,18,0.72)";
      ctx.fillRect(lx, ly, bw, 30);
      ctx.fillStyle = r.color;
      ctx.fillRect(lx, ly, 3, 30);
      label(ctx, t1, lx + 8, ly + 13, { size: 12, weight: 600, font: "system-ui, sans-serif", outline: false });
      label(ctx, t2, lx + 8, ly + 25, { size: 10, color: other ? GCS.colors.manual : MODE_COLOR[r.mode] ?? "#ccc", outline: false });
      if (st !== "ok") dot(ctx, lx + bw - 6, ly + 6, 3.5, STATUS[st], false);
    }

    let robotsOnScreen = [];
    let contactsOnScreen = [];
    // The contact (convoy, TAK member) drawn nearest a screen point.
    function contactAt(sx, sy, radius = 14) {
      let best = null;
      let bd = radius;
      for (const { ref, x, y } of contactsOnScreen) {
        const d = Math.hypot(x - sx, y - sy);
        if (d < bd) [bd, best] = [d, ref];
      }
      return best;
    }
    let marksOnScreen = [];
    let handlesOnScreen = [];
    function markAt(sx, sy, radius = 14) {
      let best = null;
      let bd = radius;
      for (const { m, x, y } of marksOnScreen) {
        const d = Math.hypot(x - sx, y - sy);
        if (d < bd) [bd, best] = [d, m];
      }
      return best;
    }
    // Vertices win over midpoints when they overlap.
    function handleAt(sx, sy, radius = 10) {
      let best = null;
      let bd = radius;
      for (const hd of handlesOnScreen) {
        const d = Math.hypot(hd.sx - sx, hd.sy - sy) + (hd.mid ? 3 : 0);
        if (d < bd) [bd, best] = [d, hd];
      }
      return best;
    }
    let areasOnScreen = [];

    function areaAt(sx, sy) {
      for (const b of areasOnScreen) if (sx >= b.x && sx <= b.x + b.w && sy >= b.y && sy <= b.y + b.h) return b.a;
      // Or on the shape itself: near a point watch's centre.
      for (const a of W.areas) {
        const at = badgeAt(a);
        const p = project(at.x, at.y);
        if (Math.hypot(p.x - sx, p.y - sy) < 14) return a;
      }
      return null;
    }

    // The robot drawn nearest a screen point, within `radius` pixels.
    function robotAt(sx, sy, radius = 24) {
      let best = null;
      let bd = radius;
      for (const { r, top } of robotsOnScreen) {
        const d = Math.hypot(top.x - sx, top.y - sy);
        if (d < bd) {
          bd = d;
          best = r;
        }
      }
      return best;
    }

    const api = {
      map,
      update,
      robotAt,
      contactAt,
      areaAt,
      markAt,
      handleAt,
      refresh: () => (liveT = 1),
      project,
      toWorld: (sx, sy) => xy(map.unproject([sx, sy])),
      // Which layers show, and the base map source.
      setLayers(layers, base) {
        pendingLayers = { layers, base };
        if (!loaded) return;
        for (const ly of LAYERS) for (const id of ly.ml ?? []) map.setLayoutProperty(id, "visibility", layers[ly.id] ? "visible" : "none");
        const sat = base === "satellite";
        map.setLayoutProperty("satellite", "visibility", sat ? "visible" : "none");
        map.setPaintProperty("ground", "fill-opacity", sat ? 0.15 : 1);
        map.setPaintProperty("hill", "fill-opacity", sat ? 0.15 : 1);
        // Satellite imagery carries on past the edge; don't mask it.
        map.setLayoutProperty("beyond", "visibility", "none");
      },
      setTheme(t) {
        theme = t;
        if (loaded) applyTheme();
      },

    };
    return api;
  }

  // ---- Shared bits -----------------------------------------------------------

  // Mode colours come from the palette in use (GCS.colors, util.js), by what
  // kind of flying or aiming the mode is.
  const MODE_ROLE = {
    AUTO: "task",
    PATROL: "task",
    SURVEY: "task",
    GUIDED: "directed",
    ORBIT: "directed",
    FOLLOW: "directed",
    TRACK: "directed",
    LOITER: "hold",
    TAKEOFF: "hold",
    SCAN: "hold",
    RTL: "home",
    LAND: "home",
    LANDED: "landed",
    MANUAL: "manual",
  };
  const MODE_COLOR = new Proxy({}, { get: (_, mode) => GCS.colors[MODE_ROLE[mode]] });
  // A robot's outline, two ways to compare ("Dev: outlines"):
  //   "exception": nothing while it's doing a task (the task's shape on the
  //                map already says which), and a colour only for what an
  //                operator may need to act on: flown by hand, returning,
  //                or free (holding with no task).
  //   "all":       every mode has its colour.
  let outlineMode = "exception";
  try {
    outlineMode = localStorage.getItem("gcs-outlines") === "all" ? "all" : "exception";
  } catch {}
  function outlineOf(r) {
    const role = MODE_ROLE[r.mode];
    if (!role || role === "landed") return null;
    if (outlineMode === "all") return GCS.colors[role];
    if (role === "manual" || role === "home") return GCS.colors[role];
    if (role === "hold" && !r.area) return GCS.colors.hold;
    return null;
  }
  const outlines = {
    get mode() {
      return outlineMode;
    },
    set mode(m) {
      outlineMode = m === "all" ? "all" : "exception";
      try {
        localStorage.setItem("gcs-outlines", outlineMode);
      } catch {}
    },
  };
  const STATUS = {
    ok: "#e9eef2",
    get warn() {
      return GCS.colors.warn;
    },
    get crit() {
      return GCS.colors.crit;
    },
  };
  const KIND_ICON = { watch: "◎", patrol: "⇋", survey: "▦", follow: "↝" };

  // A task's kind, drawn with a white halo like the contacts, for the map
  // with task labels off. It used to be the text character above in a dark
  // box, which read as a black square with something small in it.
  // A task with nobody on it but a relief on the way: a ring that fills in
  // the covered colour as the relief closes. Amber alone said "nobody is on
  // this", which made a battery swap look like an abandoned task.
  function coverArc(ctx, x, y, t) {
    if (t == null) return;
    const r = 16;
    ctx.save();
    ctx.lineCap = "butt";
    // The whole ring is there from the start, in the uncovered colour, and
    // turns to the covered one as the relief closes: amber to green, not
    // nothing to green, so what is left to go is as visible as what is done.
    ctx.strokeStyle = "rgba(0,0,0,0.55)";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = GCS.colors.taskOpen;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = GCS.colors.taskCovered;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * t);
    ctx.stroke();
    ctx.restore();
  }

  function taskGlyph(ctx, kind, x, y, colour) {
    const path = () => {
      ctx.beginPath();
      if (kind === "watch") {
        ctx.moveTo(x + 8, y);
        ctx.arc(x, y, 8, 0, Math.PI * 2);
      } else if (kind === "patrol") {
        ctx.moveTo(x - 8, y - 4.5);
        ctx.lineTo(x + 8, y - 4.5);
        ctx.moveTo(x + 4.5, y - 8);
        ctx.lineTo(x + 8, y - 4.5);
        ctx.lineTo(x + 4.5, y - 1);
        ctx.moveTo(x + 8, y + 4.5);
        ctx.lineTo(x - 8, y + 4.5);
        ctx.moveTo(x - 4.5, y + 1);
        ctx.lineTo(x - 8, y + 4.5);
        ctx.lineTo(x - 4.5, y + 8);
      } else if (kind === "survey") {
        ctx.rect(x - 8, y - 8, 16, 16);
        ctx.moveTo(x, y - 8);
        ctx.lineTo(x, y + 8);
        ctx.moveTo(x - 8, y);
        ctx.lineTo(x + 8, y);
      } else {
        ctx.moveTo(x - 9, y + 2.5);
        ctx.quadraticCurveTo(x - 4.5, y - 6.5, x - 0.5, y);
        ctx.quadraticCurveTo(x + 3.5, y + 6, x + 8.5, y - 3);
        ctx.moveTo(x + 4.5, y - 5);
        ctx.lineTo(x + 9, y - 3);
        ctx.lineTo(x + 6.5, y + 1);
      }
    };
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    // A dark halo, not a white one: mint and amber are both light, so white
    // under them left the shape with nothing to sit against.
    ctx.strokeStyle = "rgba(0,0,0,0.8)";
    ctx.lineWidth = 4.5;
    path();
    ctx.stroke();
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2.4;
    path();
    ctx.stroke();
    if (kind === "watch") {
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fillStyle = colour;
      ctx.fill();
    }
    ctx.restore();
  }
  // The symbol's two states. On the night map they are lifted: a colour
  // chosen to read against a pale map is quiet against a dark one, which is
  // the same problem the day map has in reverse and the ground shape already
  // solves by dimming.
  const taskColour = (a, night = false) => {
    const c = a.covered ? GCS.colors.taskCovered : GCS.colors.taskOpen;
    return night ? GCS.util.rgb(GCS.util.hex(c).map((v) => Math.min(255, v * 1.35 + 18))) : c;
  };

  // Map layers an operator can turn on and off. `on` marks the ones showing
  // to begin with: a quiet map (tasks, robots, what's been found, buildings),
  // with routes, labels, thumbnails and the rest a toggle away. `ml` are the MapLibre layers
  // behind it; the rest are drawn on the overlay and check state.layers.
  // Grouped by what the layer is about, in the order the panel shows
  // them. It was one flat list of seventeen in the order they were added,
  // so "Robot labels" sat eight rows from "Drones" and you read the whole
  // list to find anything.
  const LAYER_GROUPS = [
    { id: "robots", label: "Robots" },
    { id: "flight", label: "Where they fly and look" },
    { id: "tasks", label: "Tasks" },
    { id: "seen", label: "What the cameras found" },
    { id: "radio", label: "Radio" },
    { id: "tak", label: "Shared with TAK" },
    { id: "ground", label: "Ground" },
  ];
  const LAYERS = [
    { group: "robots", id: "drones", on: true, label: "Drones", desc: "The drones themselves: marker, height stem, label and thumbnail" },
    { group: "robots", id: "cameras", on: true, label: "Fixed cameras", desc: "The PTZ cameras themselves" },
    { group: "robots", id: "labels", label: "Robot labels", desc: "The card beside each robot: name, task, mode, battery, height. Off leaves just the arrows" },
    { group: "robots", id: "camrobots", label: "Robots in the camera view", desc: "Mark the other drones and cameras on the full-screen camera picture" },
    { group: "robots", id: "thumbs", label: "Camera thumbnails", desc: "Live pictures beside the robots" },
    { group: "flight", id: "routes", label: "Where robots are going", desc: "Route ahead, go-to targets, orbits", ml: ["paths", "intents"] },
    { group: "flight", id: "trails", label: "Trails", desc: "Where they've been", ml: ["trails"] },
    { group: "flight", id: "footprints", label: "Camera footprints", desc: "What each camera can see", ml: ["footprints", "footprint-edges"] },
    { group: "tasks", id: "tasks", on: true, label: "Tasks", desc: "Watch points, patrol lines, survey areas, badges", ml: ["area-fill", "area-line"] },
    { group: "tasks", id: "zones", on: true, label: "Keep-out areas", desc: "Shapes nothing of ours flies into", ml: ["zone-fill", "zone-line"] },
    { group: "tasks", id: "tasklabels", label: "Task labels", desc: "The badge on each task: name, who's on it, status. Off leaves its icon" },
    // All off to begin with: the map opens showing your own robots and
    // tasks, and what the cameras have found is something you ask for.
    // (Starting a plant-health survey turns its layer on, since the map it
    // draws is the whole point of asking for one.)
    { group: "seen", id: "people", label: "People detected", desc: "Person detections from the cameras" },
    { group: "seen", id: "vehicles", label: "Vehicles detected", desc: "Vehicle detections from the cameras" },
    { group: "seen", id: "detlabels", label: "Detection labels", desc: "The words beside each detection. Off leaves the diamonds" },
    { group: "seen", id: "health", label: "Plant health (NDVI)", desc: "What a plant-health survey has read: red poor, yellow stressed, green healthy, grey not a plant" },
    { group: "radio", id: "mesh", on: true, label: "Mesh links", desc: "Radio hops to the camera masts, by quality" },
    { group: "radio", id: "dropouts", label: "Where links drop", desc: "Every place the mesh has failed this session, grouped: the holes repeat" },
    { group: "tak", id: "tak", label: "TAK contacts", desc: "Ground teams and vehicles", on: true },
    { group: "tak", id: "markers", label: "Markers", desc: "Points you dropped (shared to TAK)" },
    { group: "ground", id: "buildings", on: true, label: "3D buildings & trees", ml: ["buildings", "trees"] },
  ];
  // Base maps. Real deployments will have several GIS sources here.
  // The layers that put words and pictures on the map; "Hide all map
  // labels" (J) switches these together.
  const LABEL_LAYERS = ["labels", "thumbs", "tasklabels", "detlabels"];
  const BASES = [
    { id: "mock", label: "Mock world", desc: "Vector, drawn from the simulator" },
    { id: "satellite", label: "Satellite imagery", desc: "Esri World Imagery, online; the mock world lines up with it" },
  ];

  // Edit handles of a task's shape, in world metres: vertices (i) and
  // segment midpoints (mid: insert after i).
  function handlesOf(a) {
    const g = a.geom;
    if (g.type === "point") return [{ x: g.x, y: g.y, i: 0 }];
    if (g.type !== "line" && g.type !== "area") return [];
    const out = g.pts.map(([x, y], i) => ({ x, y, i }));
    const n = g.pts.length;
    const segs = g.type === "area" || g.closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const [ax, ay] = g.pts[i];
      const [bx, by] = g.pts[(i + 1) % n];
      out.push({ x: (ax + bx) / 2, y: (ay + by) / 2, i, mid: true });
    }
    return out;
  }

  // Where a task's badge sits: the point, a line's middle vertex, an
  // area's centroid.
  const BADGE_DROP = 14;
  const badgeDrop = (a) => (a.geom.type === "object" ? BADGE_DROP : 0);
  function badgeAt(a) {
    const g = a.geom;
    if (g.type === "line") {
      const m = g.pts[Math.floor((g.pts.length - 1) / 2)];
      const n = g.pts[Math.ceil((g.pts.length - 1) / 2)];
      return { x: (m[0] + n[0]) / 2, y: (m[1] + n[1]) / 2 };
    }
    // An area: on its edge, not in the middle of the ground it covers. The
    // northern edge's midpoint, which is stable however the map is turned,
    // unlike "whichever edge is at the top of the screen".
    if (g.type === "area" && g.pts?.length > 2) {
      let best = null;
      for (let i = 0; i < g.pts.length; i++) {
        const [ax, ay] = g.pts[i];
        const [bx, by] = g.pts[(i + 1) % g.pts.length];
        const mid = { x: (ax + bx) / 2, y: (ay + by) / 2 };
        if (!best || mid.y > best.y) best = mid;
      }
      return best;
    }
    // A moving object: at the object itself. Its badge is dropped below
    // the object's icon on screen (BADGE_DROP), whichever way the map is
    // turned; an offset in metres could land right on it.
    return W.areaAnchor(a);
  }

  // A robot's status follows its problems, not the alert list: an alert
  // nobody has acknowledged counts only while its problem is still going
  // on. Otherwise every robot ends up flagged for things long since over,
  // and the flag stops meaning "look at this one".
  function statusOf(r) {
    return statusFull(r).level;
  }
  // The dot used to light for any link under 45 as well, which meant a weak
  // link and a flat battery looked the same and the common one was lit most
  // of the time: a drone passing behind a building dips under 45 for a few
  // seconds every lap. A link now reaches the dot the way everything else
  // does, through an alert, which holds and clears on its own thresholds
  // (see W.alertRules). Battery stays a direct check because it is a hard
  // limit rather than a thing that comes back by itself.
  function statusFull(r) {
    const unacked = W.alerts.filter((a) => a.robot === r.id && !a.acked && W.alertActive(a));
    const worst = (lvl) => unacked.find((a) => a.level === lvl);
    // `cause` picks the mark on the map: a flat battery and a lost link were
    // the same red dot, and they call for different things.
    // A weak link is by far the commonest reason a robot is flagged, so it
    // has its own mark too: left as the dot, the dot was nearly all anyone saw.
    const cause = (a) => (a.key === "nolink" ? "link" : a.key === "link" ? "weak" : /^bat|^autortl/.test(a.key) ? "battery" : "other");
    if (r.battery < 15) return { level: "crit", cause: "battery", why: `Battery critical (${Math.round(r.battery)}%)` };
    const c = worst("crit");
    if (c) return { level: "crit", cause: cause(c), why: c.text };
    if (r.battery < 25) return { level: "warn", cause: "battery", why: `Battery low (${Math.round(r.battery)}%)` };
    const wn = worst("warn");
    if (wn) return { level: "warn", cause: cause(wn), why: wn.text };
    return { level: "ok", cause: null, why: "" };
  }

  function dot(ctx, x, y, r, color, outline = true) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    if (outline) {
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  function label(ctx, s, x, y, { size = 11, color = "#e9eef2", align = "left", weight = 500, font = "ui-monospace, monospace", outline = true } = {}) {
    ctx.font = `${weight} ${size}px ${font}`;
    ctx.textAlign = align;
    ctx.textBaseline = "alphabetic";
    if (outline) {
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(0,0,0,0.7)";
      ctx.strokeText(s, x, y);
    }
    ctx.fillStyle = color;
    ctx.fillText(s, x, y);
  }

  GCS.map = { create, ll, xy, statusOf, statusFull, badgeAt, MODE_COLOR, STATUS, KIND_ICON, FIGURE, HULL, LAYERS, LAYER_GROUPS, LABEL_LAYERS, BASES, outlineOf, outlines };
})();
