// The app: state, the frame loop, the two modes and the moves between them,
// and the mouse on the map. Everything a command does to the app goes
// through GCS.app.
//
// Modes:
//   overview  the fleet map (MapLibre); select robots, group them, start area
//             commands, task them, watch alerts
//   remote    "possessing" one robot: its camera (three.js) fills the screen,
//             the map shrinks to a minimap, the sticks fly it (or pan, tilt
//             and zoom a PTZ camera). Observing is remote on a robot someone
//             else is flying: the same view, controls locked.

(function () {
  const { clamp, fit, D2R } = GCS.util;
  const W = GCS.world;
  const T = window.THREE;
  const $ = (id) => document.getElementById(id);
  const ll = (p) => GCS.map.ll(p.x, p.y);

  const state = (GCS.state = {
    mode: "overview",
    selected: null,
    selectedArea: null,
    selectedMark: null, // a marker or detection id
    selectedTarget: null, // a contact: the convoy or a TAK member (a trackable ref)
    dragHandle: null,
    group: new Set(),
    possessed: null,
    observing: false,
    camOnly: false, // remoting a drone gives its camera; flying it is a second step
    modality: "kbm",
    theme: new URLSearchParams(location.search).get("theme") ?? { day: "day", bright: "day", dusk: "dark", night: "dark" }[new URLSearchParams(location.search).get("palette")] ?? localStorage.getItem("gcs-theme") ?? (matchMedia("(prefers-color-scheme: light)").matches ? "day" : "dark"),
    me: "OP-1",
    showRoster: true,
    rosterTab: "robots", // robots | areas
    // What the Robots and Tasks lists are filtered by (the boxes at their top).
    filter: { robots: "", areas: "" },
    // Map layers and base map, remembered between visits.
    layers: {
      ...Object.fromEntries(GCS.map.LAYERS.map((l) => [l.id, !!l.on])),
      ...JSON.parse(localStorage.getItem("gcs-layers-3") ?? "{}"),
    },
    // The snow world is nowhere on Earth: imagery of Halifax under it is
    // the wrong place showing through, so it only has the drawn base. The
    // town's remembered choice is left alone for when you go back.
    base: GCS.worldId === "snow" ? "mock" : (localStorage.getItem("gcs-base") ?? "mock"),
    layersOpen: false,
    // Dev: which HUD design the camera view draws (classic | pins).
    hudStyle: localStorage.getItem("gcs-hud") ?? "pins",
    // OpenBridge palette (day | bright | dusk | night); ?palette= in the URL sets it.
    palette: new URLSearchParams(location.search).get("palette") ?? localStorage.getItem("gcs-palette") ?? "dusk",
    // OpenBridge is the default; only a choice made with the Dev toggle is
    // remembered (gcs-style: the old gcs-look key was saved on every load).
    look: new URLSearchParams(location.search).get("look") ?? localStorage.getItem("gcs-style") ?? "openbridge",
    peek: null,
    follow: null,
    precision: false,
    ir: false,
    // Ironbow first. White hot is what operators often fly, but it is a
    // grey picture, and switching to it from daylight reads as "the colour
    // went off" rather than "this is a different camera".
    irPalette: "iron",
    // Which camera the remote view is on: "eo" daylight, "ir" thermal,
    // "ndvi" plant health. An aircraft without the one asked for shows
    // daylight, and the setting is kept for when you step back.
    cam: "eo",
    pick: null, // { prompt, cb, from, kind: point|line|polygon, pts, cursor }
    recent: [],
    history: [], // commands run from the palette, newest first
    alertFocus: null,
    hopFlash: 0,
  });

  const toast = (t, level) => GCS.ui.toast(t, level);
  GCS.on("toast", (t) => toast(t));

  // ---- Maps and renderers --------------------------------------------------

  const main = GCS.map.create($("map"));
  const mini = GCS.map.create($("minimap"), { mini: true });
  const map = main.map;
  const dpr = () => window.devicePixelRatio || 1;

  const fpvRenderer = new T.WebGLRenderer({ canvas: $("fpv"), antialias: true });
  const pipRenderer = new T.WebGLRenderer({ canvas: $("pip").querySelector("canvas"), antialias: true });
  const thumbRenderer = new T.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });

  function sized(renderer) {
    const c = renderer.domElement;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (renderer.getPixelRatio() !== dpr()) renderer.setPixelRatio(dpr());
    const size = renderer.getSize(new T.Vector2());
    if (size.x !== w || size.y !== h) renderer.setSize(w, h, false);
    return { w, h };
  }

  const mouse = { x: 0, y: 0, over: false };
  let entering = false;
  let returnView = null;

  // ---- Helpers ---------------------------------------------------------------

  function defaultRobot() {
    return W.robot(state.mode === "remote" ? state.possessed : state.selected);
  }

  function centreOn(p, zoom) {
    map.easeTo({ center: ll(p), zoom: zoom ?? Math.max(map.getZoom(), 16.5), duration: 600 });
  }

  // ---- Selection, groups & view --------------------------------------------------

  function select(id, { fly = false } = {}) {
    state.selected = id;
    // Selecting shows its details (label, route, mesh route) on the map; a
    // click on empty map puts those away again but keeps it selected.
    state.detail = true;
    if (id) {
      state.selectedArea = null;
      state.selectedMark = null;
      state.selectedTarget = null;
      state.rosterTab = "robots";
    }
    if (state.follow && state.follow !== id) state.follow = null;
    if (state.peek && id) state.peek = id;
    const r = W.robot(id);
    if (r && fly) centreOn(r);
    GCS.ui.update();
  }

  function selectArea(id, { fly = false } = {}) {
    state.selectedArea = id;
    if (id) {
      state.selected = null;
      state.selectedMark = null;
      state.selectedTarget = null;
      state.rosterTab = "areas";
    }
    const a = W.area(id);
    if (a && fly) centreOn(GCS.map.badgeAt(a));
    GCS.ui.update();
  }

  function selectMark(id, { fly = false } = {}) {
    state.selectedMark = id;
    if (id) {
      state.selected = null;
      state.selectedArea = null;
      state.selectedTarget = null;
      state.rosterTab = "points";
    }
    const m = W.mark(id);
    if (m && fly) centreOn(m);
    GCS.ui.update();
  }

  // A contact: something that moves but isn't ours to command (the convoy,
  // a TAK team member). You can follow it, with UAVs or with the map.
  function selectTarget(ref) {
    state.selectedTarget = ref;
    if (ref) {
      state.selected = null;
      state.selectedArea = null;
      state.selectedMark = null;
    }
    GCS.ui.update();
  }
  const targetScope = (ref) => {
    const t = W.trackables().find((x) => x.ref === ref);
    return t && { target: t, point: { x: t.obj.x, y: t.obj.y } };
  };

  const TABS = ["robots", "areas", "points", "history", "assistant"];
  function rosterTab(tab) {
    state.rosterTab = tab ?? TABS[(TABS.indexOf(state.rosterTab) + 1) % TABS.length];
    state.showRoster = true;
    GCS.ui.update();
  }

  function clearSelection() {
    state.selected = null;
    state.selectedArea = null;
    state.selectedMark = null;
    state.selectedTarget = null;
    state.group.clear();
    GCS.ui.update();
  }

  function toggleGroup(r) {
    const g = state.group;
    g.has(r.id) ? g.delete(r.id) : g.add(r.id);
    GCS.ui.update();
  }

  function cycleSelection(d) {
    const i = W.robots.findIndex((r) => r.id === state.selected);
    const n = W.robots.length;
    const next = W.robots[i < 0 ? (d > 0 ? 0 : n - 1) : (i + d + n) % n];
    select(next.id, { fly: true });
  }

  function selectAtCursor() {
    const { w, h } = { w: map.getContainer().clientWidth, h: map.getContainer().clientHeight };
    const r = main.robotAt(w / 2, h / 2, 44);
    if (r) return select(r.id);
    const a = main.areaAt(w / 2, h / 2);
    if (a) return selectArea(a.id);
    toast("Nothing under the reticle");
  }

  function fitAll() {
    const pts = W.robots.map((r) => ll(r)).concat([ll(W.home)], W.areas.map((a) => ll(GCS.map.badgeAt(a))));
    const lngs = pts.map((p) => p[0]);
    const lats = pts.map((p) => p[1]);
    map.fitBounds(
      [
        [Math.min(...lngs), Math.min(...lats)],
        [Math.max(...lngs), Math.max(...lats)],
      ],
      // maxZoom: a fleet all sitting on the pad is not a reason to open on
      // a view three metres across.
      { padding: { top: 80, bottom: 80, left: state.showRoster ? 330 : 60, right: 380 }, bearing: map.getBearing(), pitch: map.getPitch(), duration: 700, maxZoom: W.snow ? 14.6 : 17 },
    );
  }

  const northUp = () => map.easeTo({ bearing: 0, duration: 500 });
  const isTilted = () => map.getPitch() > 5;
  const toggleTilt = () => map.easeTo({ pitch: isTilted() ? 0 : 55, duration: 600 });

  function toggleFollow(r) {
    state.follow = state.follow === r.id ? null : r.id;
    if (state.follow) {
      select(r.id);
      toast(`Following ${r.name}`);
    }
  }
  function toggleFollowTarget(t) {
    state.follow = state.follow === t.ref ? null : t.ref;
    if (state.follow) {
      selectTarget(t.ref);
      toast(`Following ${t.name} with the map`);
    }
  }

  function applyLayers() {
    localStorage.setItem("gcs-layers-3", JSON.stringify(state.layers));
    if (GCS.worldId !== "snow") localStorage.setItem("gcs-base", state.base);
    main.setLayers(state.layers, state.base);
    mini.setLayers(state.layers, state.base);
    main.refresh();
    if (GCS.app) GCS.ui.update();
  }
  // Labels belong to things: asking for labels shows what they label too,
  // or the toggle would seem to do nothing.
  const LABELS_OF = { tasklabels: ["tasks"], labels: ["drones", "cameras"], detlabels: ["people", "vehicles"] };
  function toggleLayer(id, on = !state.layers[id]) {
    state.layers[id] = on;
    if (on) for (const dep of LABELS_OF[id] ?? []) state.layers[dep] = true;
    applyLayers();
  }
  function setBase(id) {
    if (GCS.worldId === "snow" && id !== "mock") return toast("The snow world is not a real place: there is no imagery of it", "warn");
    state.base = id;
    applyLayers();
  }
  applyLayers();

  // ---- Remote ------------------------------------------------------------------

  // Dive: fly the map down onto the robot, looking along its heading, then
  // cut to its camera.
  function enterRemote(r) {
    if (state.mode === "remote") return hop(r);
    if (entering) return;
    entering = true;
    returnView = { zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
    state.peek = null;
    state.follow = null;
    select(r.id);
    map.easeTo({ center: ll(r), zoom: 19.3, pitch: 72, bearing: r.hdg / D2R, duration: 750 });
    setTimeout(() => {
      entering = false;
      possess(r);
    }, 760);
  }

  function possess(r) {
    state.mode = "remote";
    state.possessed = r.id;
    state.selected = r.id;
    state.observing = !!r.controller && r.controller !== state.me;
    // You get its camera, and it carries on: a drone flying its task, a PTZ
    // scanning or watching its task. It keeps aiming the camera itself until
    // you move it.
    state.camOnly = !state.observing;
    if (state.camOnly) W.takeCamera(r, state.me);
    state.hopFlash = 0.25;
    GCS.ui.update();
    mini.map.resize();
    toast(
      state.observing
        ? `Observing ${r.name}: ${r.controller} is flying it`
        : state.camOnly
          ? r.kind === "ptz"
            ? `${r.name}'s camera is yours · it keeps ${r.area ? `watching ${r.area}` : r.look ? "on its point" : "scanning"} until you move it`
            : `${r.name}'s camera is yours · it keeps ${r.area ? `flying ${r.area}` : r.mode === "LANDED" ? "sitting on the pad" : "doing what it was doing"}`
          : r.area
            ? `You have ${r.name} (off ${r.area} until you let go)`
            : `You have ${r.name}`,
    );
  }

  // The second step: from the camera to the flight controls.
  function takeControls() {
    const r = W.robot(state.possessed);
    if (!r || !state.camOnly) return;
    W.takeControl(r, state.me);
    state.camOnly = false;
    GCS.ui.update();
    return r.area ? `You're flying ${r.name} (off ${r.area} until you let go)` : `You're flying ${r.name}`;
  }

  // And back: the autopilot flies again, you keep the camera.
  function cameraOnly() {
    const r = W.robot(state.possessed);
    if (!r || r.kind !== "mu" || state.observing) return;
    const held = r.controller === state.me; // you were flying it: keep your aim
    if (r.controller === state.me) W.release(r);
    W.takeCamera(r, state.me);
    if (held) W.holdCamera(r);
    state.camOnly = true;
    GCS.ui.update();
  }

  // Give the camera back to the robot's own aiming (its scan or task).
  function cameraAuto() {
    const r = W.robot(state.possessed);
    if (!r || !state.camOnly) return;
    W.freeCamera(r);
    GCS.ui.update();
    return `${r.name} is aiming its camera again`;
  }

  // Let go of whatever you had of the possessed robot.
  function letGo(r, quiet) {
    if (state.observing) return;
    if (state.camOnly) {
      W.releaseCamera(r);
      if (!quiet) toast(`${r.name}'s camera released · it carries on`);
      return;
    }
    W.release(r);
    W.releaseCamera(r);
    if (!quiet) toast(r.area ? `${r.name} back on ${r.area}` : r.kind === "ptz" ? `${r.name} back to scanning` : `${r.name} holding where you left it`);
  }

  function exitRemote({ keepMode = false } = {}) {
    if (state.mode !== "remote") return;
    const r = W.robot(state.possessed);
    if (keepMode && !state.observing) {
      r.controller = null;
      W.releaseCamera(r);
    } else letGo(r);
    state.mode = "overview";
    state.possessed = null;
    state.cam = "eo";
    state.observing = false;
    state.camOnly = false;
    state.precision = false;
    state.ir = false;
    GCS.ui.update();
    map.jumpTo({ center: ll(r), zoom: 19.3, pitch: 72, bearing: r.hdg / D2R });
    map.easeTo({ center: ll(r), ...(returnView ?? { zoom: 16.5, pitch: 40, bearing: 0 }), duration: 750 });
  }

  function hop(r) {
    if (state.mode !== "remote") return enterRemote(r);
    if (r.id === state.possessed) return;
    letGo(W.robot(state.possessed), true);
    possess(r);
    state.hopFlash = 0.45;
  }

  function hopBy(d) {
    const i = W.robots.findIndex((r) => r.id === state.possessed);
    const n = W.robots.length;
    hop(W.robots[(i + d + n) % n]);
  }

  function requestControl(r) {
    const who = r.controller;
    toast(`Asked ${who} for ${r.name}…`);
    setTimeout(() => {
      if (r.controller !== who) return;
      W.takeControl(r, state.me);
      if (state.possessed === r.id) {
        state.observing = false;
        state.camOnly = false;
      }
      toast(`${who} handed ${r.name} to you`, "ok");
      GCS.ui.update();
    }, 2500);
  }

  function reticlePoint() {
    const r = W.robot(state.possessed);
    const g = r && GCS.fpv.groundRay(r, 0, 0, 3000);
    return g ? { x: g.x, y: g.y } : null;
  }

  function addMarker(point) {
    const m = W.addMarker(point.x, point.y, state.me);
    if (state.mode === "overview") selectMark(m.id);
    return `${m.label} dropped · shared with TAK`;
  }

  // ---- Detection snapshots ---------------------------------------------------------

  // What the detecting camera saw, cut out to the subject's bounding box: the
  // same camera position, turned and zoomed so the person or car fills it.
  // Big enough that a face in it is a face: at 96 the picture on a child's
  // head came to about ten pixels, which confirms nobody.
  const SNAP = 176;
  function snapshot(d, view = {}) {
    const r = W.robot(d.by);
    // (view.at aims at a point instead: the same frame with or without the
    // subject in it, which is how the photo gets checked against the claim.)
    const p = view.at ?? (d.car ? W.traffic.find((c) => c.id === d.car) : W.people.find((q) => q.id === (d.person ?? d.animal)));
    if (!r || !p) return;
    const camZ = (r.gz ?? W.groundZ(r.x, r.y)) + Math.max(r.alt, 0.9) + 0.25;
    const midZ = W.groundZ(p.x, p.y) + (p.child ? 0.68 : 0.9);
    const horiz = Math.hypot(p.x - r.x, p.y - r.y);
    const dist = Math.hypot(horiz, camZ - midZ);
    // Frame about 2.4 m: the person (1.8 m) plus a margin, like a padded box
    // (6 m for a 4.4 m car).
    // A child gets a tighter frame than an adult: the same picture of
    // somebody two thirds the height left her small in the middle of it.
    const fov = 2 * Math.atan((p.vessel ? 42 : d.car ? 3 : p.dog ? Math.max(0.7, 1.1 * (p.size ?? 1)) : p.child ? 0.9 : 1.2) / dist);
    const saved = { hdg: r.hdg, gimbal: r.gimbal, zoom: r.zoom };
    r.hdg = Math.atan2(p.x - r.x, p.y - r.y);
    r.gimbal = -Math.atan2(camZ - midZ, horiz) / D2R;
    r.zoom = clamp(Math.tan(GCS.fpv.HFOV / 2) / Math.tan(fov / 2), 1, 400);
    thumbRenderer.setPixelRatio(dpr());
    thumbRenderer.setSize(SNAP, SNAP, false);
    // A thermal aircraft sends the picture it found them with.
    GCS.fpv.renderView(thumbRenderer, r, SNAP, SNAP, r.thermal && d.thermal ? { ir: true, palette: state.irPalette, ...view } : view);
    Object.assign(r, saved);
    const c = document.createElement("canvas");
    c.width = c.height = SNAP * dpr();
    const ctx = c.getContext("2d");
    ctx.drawImage(thumbRenderer.domElement, 0, 0, c.width, c.height);
    // Something in the way (trees, a building, the hill) gives a flat square
    // of one colour that reads as a broken picture. Say so instead.
    //
    // And so does a frame with something in it that is not the subject. A
    // detection is good for a few seconds, and the picture is taken now,
    // from where the aircraft has got to: she walks under a tree in between
    // and the photo sent with "is this her?" is the tree. The same test the
    // detector uses, asked again at the moment of the photo.
    let hidden = false;
    if (!view.at) {
      const v = W.bodyView(r.x, r.y, camZ, p, d.car ? "Vehicle" : d.animal ? "Animal" : "Person");
      hidden = r.thermal && d.thermal ? v.warm < 0.1 : v.clear < 0.3;
      // How much of them this frame has, for whoever wants a better one.
      d.snapView = v.clear;
    }
    d.snapBlank = hidden || isFlat(ctx, c.width);
    if (d.snapBlank) drawNoView(ctx, c.width, !!d.car);
    d.snap = c.toDataURL("image/jpeg", 0.85);
    d.snapImg = new Image();
    d.snapImg.src = d.snap;
  }
  // Nothing in the frame: next to no pixels that differ from the frame's
  // own average colour.
  //
  // This used to go by the spread of brightness over a coarse grid, and it
  // threw away good pictures. A child seen from nearly overhead is a small
  // shape about as bright as the grass around them, different in colour
  // and not in brightness, so a perfectly clear view was called blank and
  // the operator was asked "is this her?" over the grey stand-in. Colour,
  // every pixel, and a count rather than an average.
  function isFlat(ctx, size) {
    const px = ctx.getImageData(0, 0, size, size).data;
    let r = 0, g = 0, b = 0;
    const n = px.length / 4;
    for (let i = 0; i < px.length; i += 4) {
      r += px[i];
      g += px[i + 1];
      b += px[i + 2];
    }
    r /= n;
    g /= n;
    b /= n;
    let odd = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (Math.abs(px[i] - r) + Math.abs(px[i + 1] - g) + Math.abs(px[i + 2] - b) > 60) odd++;
    }
    return odd < n * 0.002;
  }
  // A stand-in that can't be mistaken for camera video: a grey outline of
  // what was detected, a dashed frame and a caption.
  function drawNoView(ctx, size, car) {
    const u = size / 96;
    ctx.fillStyle = "#20262c";
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = "#5b6670";
    ctx.lineWidth = 1.5 * u;
    ctx.setLineDash([4 * u, 4 * u]);
    ctx.strokeRect(3 * u, 3 * u, size - 6 * u, size - 6 * u);
    ctx.setLineDash([]);
    ctx.fillStyle = "#8b96a1";
    ctx.beginPath();
    if (car) {
      ctx.roundRect(20 * u, 40 * u, 56 * u, 16 * u, 4 * u);
      ctx.roundRect(32 * u, 28 * u, 30 * u, 14 * u, 4 * u);
      ctx.arc(34 * u, 58 * u, 6 * u, 0, Math.PI * 2);
      ctx.arc(62 * u, 58 * u, 6 * u, 0, Math.PI * 2);
    } else {
      ctx.arc(48 * u, 26 * u, 9 * u, 0, Math.PI * 2);
      ctx.roundRect(34 * u, 38 * u, 28 * u, 30 * u, 9 * u);
    }
    ctx.fill();
    ctx.fillStyle = "#e9eef2";
    ctx.font = `600 ${11 * u}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText("No clear view", size / 2, 86 * u);
  }
  GCS.on("detection", snapshot);

  // ---- A search asks ------------------------------------------------------
  //
  // A survey marked as looking for somebody puts what it finds in front of
  // the operator rather than deciding anything: a fresh frame, what the
  // detector makes of it, and three answers. Yes puts an aircraft on them
  // and stands the search down to the crew the task says it wants once
  // found, which sends the rest back to the jobs they were taken off. A
  // mapping survey has this flag off and stays quiet, because a survey over
  // a park that asks about every passer-by is a survey nobody runs twice.
  const ASK_CONF = 0.45;
  const asked = new Map(); // detection id -> when we last asked
  // After "Closer look": what the detector could say when you asked for
  // one, so the next question waits for it to be able to say more.
  const lookAgain = new Map();
  // Which side of them the camera is on, as a bearing from them to it.
  const sideOf = (d) => {
    const r = W.robot(d.by);
    return r ? Math.atan2(r.x - d.x, r.y - d.y) : 0;
  };
  const turned = (d, from) => {
    const a = Math.abs(sideOf(d) - from) % (2 * Math.PI);
    return Math.min(a, 2 * Math.PI - a);
  };
  const knownOf = (d) => ["child", "animal", "clothes", "bottom", "pack", "hat"].filter((k) => d.looks?.[k] != null).length;

  function askAbout(det, area) {
    // The question is "is this them?", and it is only a question with a
    // picture of them in it. Asked over a blank frame it is a guess the
    // operator is being invited to make for the machine. So no picture, no
    // question: look again shortly, from wherever the aircraft has got to.
    snapshot(det);
    if (det.snapBlank) return void asked.set(det.id, W.t + 0.5);
    asked.set(det.id, Infinity);
    const by = W.robot(det.by);
    // Found by heat and not yet made out: say that, rather than "looks
    // like" about something the camera cannot describe.
    const person = !!det.person;
    const vague = det.looks?.child == null && det.looks?.animal !== true && !det.looks?.clothes;
    const unknown = det.thermal && vague;
    const want = area.looking ? `Looking for ${W.lookingName(area)} · ` : "";
    GCS.ui.askConfirm({
      // The picture from the report beside the picture from the camera,
      // when there is a report: matching the two is the whole question.
      ref: person ? GCS.scenarios?.reference?.() : null,
      title: `${unknown ? "Heat source" : "Possible match"} · ${Math.round(det.conf * 100)}%`,
      sub: [
        unknown
          ? `${want}part of something warm, not enough in view to say what`
          : vague
            ? `${want}not enough in view yet to say who or what this is`
            : `${want}${want ? "this" : "This"} one looks like ${W.describeLooks(det)}`,
        `${by ? by.name : "GCS"}${det.thermal ? " · thermal camera" : ""} · ${area.name} · ${det.sight != null ? `${Math.round(det.sight * 100)}% of them in view` : "partly obscured"}`,
      ].join("\n"),
      img: det.snap,
      actions: [
        { label: "Yes", kind: "yes", run: () => confirmFound(det, area) },
        {
          label: "Closer look",
          kind: "",
          run: () => {
            const r = W.robot(det.by);
            if (r) {
              if (!W.areas.some((a) => a.kind === "follow" && a.geom.ref === det.id)) {
                const a = W.addArea({ kind: "follow", geom: { type: "object", ref: det.id }, robots: [r], name: "Unconfirmed contact" });
                a.alt = 34;
              }
              // One aircraft, one closer look: the one it was pulled off is
              // not left on the list with nobody on it.
              for (const x of W.areas.filter((q) => q.kind === "follow" && q.name === "Unconfirmed contact" && !q.robots.length)) W.removeArea(x);
              r.circle = true;
              W.sayCircling(r);
            }
            // Ask again when there is something new to show, not on a
            // timer. It used to wait a flat 20 seconds, however good the
            // view had become in the first five. Now: a few seconds for
            // the aircraft to start round, then as soon as the detector
            // can say more than it could or the camera has got round to
            // another side of them, and after 20 seconds regardless.
            asked.set(det.id, W.t + 4);
            lookAgain.set(det.id, { known: knownOf(det), conf: det.conf, side: sideOf(det), by: W.t + 20 });
          },
        },
        {
          label: "No",
          kind: "no",
          run: () => {
            const held = W.areas.find((a) => a.kind === "follow" && a.geom.ref === det.id && a.name === "Unconfirmed contact");
            if (held) W.removeArea(held);
            W.removeMark(det);
            W.alert(null, "info", `ruled-out-${det.id}`, `${det.id} ruled out by the operator · ${area.name} continues`, { x: det.x, y: det.y });
          },
        },
      ],
    });
  }

  function confirmFound(det, area) {
    // The card can sit open long enough for the detection to age out.
    if (!W.mark(det.id)) return toast("That detection has gone: nothing to follow. The search continues.", "warn");
    const by = W.robot(det.by);
    const held = W.areas.find((a) => a.kind === "follow" && a.geom.ref === det.id);
    const hold = held ?? W.addArea({ kind: "follow", geom: { type: "object", ref: det.id }, robots: by ? [by] : [], name: "Confirmed · following" });
    hold.name = "Confirmed · following";
    hold.alt = 34;
    // A closer look started earlier can have lost its aircraft to another
    // closer look since. The one that has her in view now takes it.
    if (by && !hold.robots.length) W.assign(by, hold);
    // Circling was for the closer look: getting round to the side for a
    // view of who it is. Once you have said who it is, it goes back to
    // trailing them. It used to keep circling, because "Closer look" turned
    // it on and nothing ever turned it off.
    for (const id of hold.robots) {
      const r = W.robot(id);
      if (r?.circle) {
        r.circle = false;
        W.sayCircling(r);
      }
    }
    // "Stay once found" is how many stay with the person, and the aircraft
    // already following them is the first of those. It used to be counted
    // on top: one followed, and another carried on flying the search
    // lanes over somebody who had been found.
    const more = Math.max(0, (area.crew?.hold ?? 0) - hold.robots.length);
    const join = area.robots
      .map(W.robot)
      .filter((r) => r && r.kind !== "ptz")
      .sort((p, q) => q.battery - p.battery)
      .slice(0, more);
    for (const r of join) W.assign(r, hold);
    const sent = W.standDown(area, 0);
    if (!area.robots.length) W.removeArea(area);
    // And the closer looks at other people that this search asked for:
    // they were to find out whether it was her, and now that is known.
    for (const a of W.areas.filter((x) => x.kind === "follow" && x.name === "Unconfirmed contact" && x !== hold)) {
      for (const m of W.standDown(a, 0)) sent.push(m);
      W.removeArea(a);
    }
    const back = sent.filter((m) => m.to).length;
    W.alert(by, "crit", `confirmed-${det.id}`, `Confirmed by the operator · ${by ? by.name : "GCS"} holding`, { x: det.x, y: det.y });
    if (sent.length) toast(`${area.name} stood down · ${sent.length} released${back ? `, ${back} back on their previous tasks` : ""}`, "ok");
    selectArea(hold.id, { fly: true });
    GCS.scenarios?.onConfirmed?.(det, hold);
  }

  // Watched on the clock rather than only when a detection first appears:
  // the first sighting of somebody under trees is usually too poor to ask
  // about, and the one worth asking about comes a few seconds later.
  // asked holds the earliest time we may ask about a detection again:
  // Infinity once it has been answered, a few seconds out after a closer
  // look, absent if it has never come up.
  GCS.on("tick", () => {
    if (GCS.ui.confirmOpen()) return;
    for (const d of W.detections) {
      // Animals get as far as the matching test rather than being skipped
      // before it, so a dog in the park is counted among what the search
      // passed over instead of vanishing from the account of itself.
      if ((!d.person && !d.animal) || d.conf < ASK_CONF || W.t - d.t > 3) continue;
      if (W.t < (asked.get(d.id) ?? -1)) continue;
      // A warm patch that a daylight aircraft is on its way to look at:
      // wait for what it sees rather than asking about the blob.
      if (W.heatOnly(d) && d.cuedAt != null && W.t - d.cuedAt < 40) continue;
      const again = lookAgain.get(d.id);
      // Something new is either more that the detector can say, or a
      // different side of them: a third of the way round is a different
      // picture even when the description has not changed.
      if (again && W.t < again.by && knownOf(d) <= again.known && turned(d, again.side) < 1.05) continue;
      lookAgain.delete(d.id);
      const area = W.searchAreaAt(d.x, d.y);
      if (!area) continue;
      // A look sent by a ground sensor is not a search for somebody
      // described: whatever sent it asks about what it finds.
      if (area.cue) continue;
      // A search for a child does not ask about every adult it finds. It
      // passes over the ones the detector is sure are not who you want,
      // counts them, and says so on the task.
      if (!W.matchesLooking(area, d)) {
        asked.set(d.id, Infinity);
        area.passed = (area.passed ?? 0) + 1;
        continue;
      }
      askAbout(d, area);
      return;
    }
  });

  // ---- Alerts --------------------------------------------------------------------

  const LEVEL = { crit: 0, warn: 1, info: 2 };
  function nextAlert() {
    const open = W.alerts.filter((a) => !a.acked).sort((a, b) => LEVEL[a.level] - LEVEL[b.level] || b.t - a.t);
    if (!open.length) return;
    const i = open.findIndex((a) => a.id === state.alertFocus);
    jumpToAlert(open[(i + 1) % open.length]);
  }

  function jumpToAlert(a) {
    state.alertFocus = a.id;
    if (state.mode === "remote") exitRemote();
    if (a.robot) select(a.robot);
    if (a.area && W.area(a.area)) selectArea(a.area);
    const where = a.where ?? W.robot(a.robot);
    if (where) {
      state.follow = null;
      setTimeout(() => centreOn(where), state.mode === "overview" ? 0 : 800);
    }
    GCS.ui.update();
  }

  function ackAlert() {
    const a = W.alerts.find((x) => x.id === state.alertFocus && !x.acked) ?? W.alerts.find((x) => !x.acked);
    if (!a) return;
    a.acked = true;
    GCS.ui.update();
    return `Acknowledged: ${a.robot ?? a.area ?? ""} ${a.text}`;
  }

  // Vehicle detections come in floods (busy streets): one toast for a burst,
  // not one each. They're all still in the alerts list.
  let carBurst = null;
  GCS.on("alert", (a) => {
    GCS.ui.update();
    if (!a.text.startsWith("Vehicle detected")) return toast(`${a.robot ?? a.area ?? "GCS"}: ${a.text}`, a.level === "info" ? "ok" : a.level);
    if (!carBurst) {
      carBurst = { n: 0, by: new Set() };
      setTimeout(() => {
        const { n, by } = carBurst;
        carBurst = null;
        toast(n === 1 ? `${[...by][0]}: Vehicle detected` : `${n} vehicles detected (${[...by].join(", ")})`, "ok");
      }, 2000);
    }
    carBurst.n++;
    carBurst.by.add(a.robot ?? a.area ?? "GCS");
  });

  // ---- Picking points, lines and areas ----------------------------------------------

  // start: a first vertex for a line or area (e.g. where you right-clicked).
  function pick(prompt, cb, { from = null, kind = "point", start = null, cmdId = null } = {}) {
    if (state.mode !== "overview") return;
    const pts = start && kind !== "point" ? [[start.x, start.y]] : [];
    state.pick = { prompt, cb, from, kind, pts, cursor: null, cmdId };
    GCS.ui.update();
  }
  // Choosing an area out of the blocks the map already knows (a park, a
  // cemetery, a playing field): click one to add it or take it away. The
  // search goes over what is selected and whatever lies between, as one
  // shape. Quicker than drawing, and nothing to drag into place.
  function pickBlocks(prompt, blocks, cb, { at = null } = {}) {
    if (state.mode !== "overview") return;
    state.pick = { prompt, cb, kind: "blocks", pts: [], blocks, cursor: null };
    // After whatever else this click set moving (an alert, a card closing).
    if (at) {
      state.follow = null;
      // Far enough out that everything already picked is on the screen with
      // room round it: zoom 16 is about 0.88 m to the pixel here, and each
      // level out doubles that.
      const far = Math.max(60, ...blocks.filter((b) => b.on).flatMap((b) => b.pts.map((q) => Math.hypot(q[0] - at.x, q[1] - at.y))));
      const c = map.getContainer();
      const zoom = Math.min(16, 16 - Math.log2((far * 2.5) / (0.88 * Math.min(c.clientWidth, c.clientHeight))));
      setTimeout(() => map.easeTo({ center: ll(at), zoom, pitch: 0, duration: 500 }), 60);
    }
    GCS.ui.update();
  }
  // Painting an area: the first search after a report. It opens as a red
  // wash over a circle with the report in the middle of it. The circle's
  // edge drags in and out; dragging anywhere else paints more ground in
  // with a brush of one of three sizes. What is searched is everything
  // painted. (It was blocks before this: shapes the map already knew, to
  // click on or off. In open country the map knows very little, and the
  // ground somebody has in mind is rarely the shape of a park.)
  const BRUSHES = [20, 45, 90]; // metres, the brush's radius
  const BRUSH_NAMES = ["small", "medium", "large"];
  function pickPaint(prompt, cb, { at, radius = 200 } = {}) {
    if (state.mode !== "overview" || !at) return;
    state.pick = { prompt, cb, kind: "paint", pts: [], at: { x: at.x, y: at.y }, r: radius, strokes: [], undo: [], brush: 1, erase: false, cursor: null };
    state.follow = null;
    const c = map.getContainer();
    // Far enough out that the circle is on the screen with room to paint
    // round it: zoom 16 is about 0.88 m to the pixel here.
    // The circle starts small, to be pulled out, so leave room for that.
    const zoom = Math.min(16, 16 - Math.log2((Math.max(radius, 300) * 2.8) / (0.88 * Math.min(c.clientWidth, c.clientHeight))));
    setTimeout(() => map.easeTo({ center: ll(at), zoom, pitch: 0, bearing: 0, duration: 500 }), 60);
    GCS.ui.update();
  }
  // Which way they went, for a search already working outward from a
  // point: click or drag toward it and the search leans that way. The
  // task is live while this is open, so each answer takes effect at once
  // and it can be asked again.
  function pickSteer(a) {
    if (state.mode !== "overview" || !a?.outward) return;
    state.pick = { prompt: "Which way did they go", cb: () => {}, kind: "steer", pts: [], area: a.id, aim: null, cursor: null };
    GCS.ui.update();
  }
  // The brush takes ground out instead of putting it in.
  function toggleErase(on = !state.pick?.erase) {
    const pk = state.pick;
    if (pk?.kind !== "paint") return;
    pk.erase = on;
    GCS.ui.update();
  }
  function setBrush(i) {
    const pk = state.pick;
    if (pk?.kind !== "paint" || !BRUSHES[i]) return;
    pk.brush = i;
    GCS.ui.update();
  }
  // One dab of the brush where the cursor is: what the controller's A does.
  function paintDab(p = cursorWorld()) {
    const pk = state.pick;
    if (pk?.kind !== "paint") return;
    pk.strokes.push({ r: BRUSHES[pk.brush], erase: pk.erase, pts: [[p.x, p.y]] });
    pk.undo.push({ stroke: true });
    GCS.ui.update();
  }
  // Everything painted, as one outline with a handful of corners. It is
  // worked out on a 5 m grid: which squares are under the circle or a
  // stroke, then the line round them. Patches that do not touch are joined
  // by a strip between their nearest points, because a task is one shape.
  function paintOutline(pk) {
    const CELL = 5;
    // In the order it was done: the circle, then each stroke, painting or
    // rubbing out.
    const discs = [[pk.at.x, pk.at.y, pk.r, 1]];
    for (const st of pk.strokes) {
      const v = st.erase ? 0 : 1;
      for (let i = 0; i < st.pts.length; i++) {
        const [ax, ay] = st.pts[i];
        discs.push([ax, ay, st.r, v]);
        if (i + 1 < st.pts.length) {
          const [bx, by] = st.pts[i + 1];
          const n = Math.ceil(Math.hypot(bx - ax, by - ay) / CELL);
          for (let k = 1; k < n; k++) discs.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n, st.r, v]);
        }
      }
    }
    const x0 = Math.min(...discs.map((d) => d[0] - d[2])) - CELL * 2;
    const y0 = Math.min(...discs.map((d) => d[1] - d[2])) - CELL * 2;
    const nx = Math.ceil((Math.max(...discs.map((d) => d[0] + d[2])) - x0) / CELL) + 3;
    const ny = Math.ceil((Math.max(...discs.map((d) => d[1] + d[2])) - y0) / CELL) + 3;
    const g = new Uint16Array(nx * ny);
    for (const [cx, cy, r, v] of discs) {
      const i0 = Math.max(0, Math.floor((cx - r - x0) / CELL));
      const i1 = Math.min(nx - 1, Math.ceil((cx + r - x0) / CELL));
      const j0 = Math.max(0, Math.floor((cy - r - y0) / CELL));
      const j1 = Math.min(ny - 1, Math.ceil((cy + r - y0) / CELL));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (Math.hypot(x0 + (i + 0.5) * CELL - cx, y0 + (j + 0.5) * CELL - cy) <= r) g[j * nx + i] = v;
    }
    // Patches, numbered from 2.
    const patches = [];
    for (let s0 = 0; s0 < g.length; s0++) {
      if (g[s0] !== 1) continue;
      const id = patches.length + 2;
      const cells = [];
      const todo = [s0];
      g[s0] = id;
      while (todo.length) {
        const c = todo.pop();
        cells.push(c);
        const i = c % nx;
        for (const n of [i > 0 ? c - 1 : -1, i < nx - 1 ? c + 1 : -1, c - nx, c + nx]) if (n >= 0 && n < g.length && g[n] === 1) (g[n] = id), todo.push(n);
      }
      patches.push(cells);
    }
    if (!patches.length) return [];
    patches.sort((a, b) => b.length - a.length);
    // Specks an eraser leaves along an edge are not ground anybody meant.
    while (patches.length > 1 && patches[patches.length - 1].length < 8) for (const c of patches.pop()) g[c] = 0;
    const main0 = patches[0];
    const edge = (cells) => cells.filter((c) => [c - 1, c + 1, c - nx, c + nx].some((n) => !g[n]));
    let mainEdge = edge(main0);
    for (const other of patches.slice(1)) {
      let best = null;
      for (const a of edge(other)) for (const b of mainEdge) {
        const d = Math.hypot((a % nx) - (b % nx), Math.floor(a / nx) - Math.floor(b / nx));
        if (!best || d < best.d) best = { a, b, d };
      }
      // Nothing to join: an earlier strip already ran into this one.
      if (!best) {
        for (const c of other) main0.push(c);
        continue;
      }
      const n = Math.ceil(best.d * 2) + 1;
      for (let k = 0; k <= n; k++) {
        const i = Math.round((best.a % nx) + (((best.b % nx) - (best.a % nx)) * k) / n);
        const j = Math.round(Math.floor(best.a / nx) + ((Math.floor(best.b / nx) - Math.floor(best.a / nx)) * k) / n);
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) g[(j + dj) * nx + i + di] = 65535;
      }
      for (const c of other) main0.push(c);
      mainEdge = edge(main0.filter((c) => g[c]));
    }
    // The line round it: every side of a painted square that faces an
    // unpainted one, walked head to tail with the paint on the left. The
    // longest loop is the outside; holes are left to be searched.
    const next = new Map();
    const key = (i, j) => j * (nx + 1) + i;
    const add = (i0, j0, i1, j1) => {
      const k = key(i0, j0);
      if (!next.has(k)) next.set(k, []);
      next.get(k).push([i1, j1]);
    };
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (!g[j * nx + i]) continue;
      if (j === 0 || !g[(j - 1) * nx + i]) add(i, j, i + 1, j);
      if (i === nx - 1 || !g[j * nx + i + 1]) add(i + 1, j, i + 1, j + 1);
      if (j === ny - 1 || !g[(j + 1) * nx + i]) add(i + 1, j + 1, i, j + 1);
      if (i === 0 || !g[j * nx + i - 1]) add(i, j + 1, i, j);
    }
    let ring = [];
    for (const [k0, outs] of next) {
      while (outs.length) {
        const loop = [];
        let k = k0;
        let from = null;
        for (;;) {
          const o = next.get(k);
          if (!o?.length) break;
          // Where two painted squares meet only at a corner, keep to the left.
          let pick = 0;
          if (o.length > 1 && from) {
            const [fi, fj] = from;
            const ci = k % (nx + 1);
            const cj = Math.floor(k / (nx + 1));
            pick = o.findIndex(([ti, tj]) => (ci - fi) * (tj - cj) - (cj - fj) * (ti - ci) > 0);
            if (pick < 0) pick = 0;
          }
          const [ti, tj] = o.splice(pick, 1)[0];
          from = [k % (nx + 1), Math.floor(k / (nx + 1))];
          loop.push([x0 + from[0] * CELL, y0 + from[1] * CELL]);
          k = key(ti, tj);
          if (k === k0) break;
        }
        if (loop.length > ring.length) ring = loop;
      }
    }
    // Fewer corners (Douglas-Peucker), so the task has a shape to pull about
    // and not four hundred steps of a staircase.
    const TOL = 7;
    const simplify = (pts) => {
      if (pts.length < 3) return pts;
      const [a, b] = [pts[0], pts[pts.length - 1]];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      let far = 0;
      let at = 0;
      for (let i = 1; i < pts.length - 1; i++) {
        const d = Math.abs((b[0] - a[0]) * (a[1] - pts[i][1]) - (a[0] - pts[i][0]) * (b[1] - a[1])) / L;
        if (d > far) (far = d), (at = i);
      }
      return far <= TOL ? [a, b] : simplify(pts.slice(0, at + 1)).slice(0, -1).concat(simplify(pts.slice(at)));
    };
    if (ring.length < 8) return ring;
    const half = ring.length >> 1;
    const out = simplify(ring.slice(0, half + 1)).slice(0, -1).concat(simplify(ring.slice(half).concat([ring[0]])).slice(0, -1));
    return out.map((q) => [Math.round(q[0] * 10) / 10, Math.round(q[1] * 10) / 10]);
  }
  // The selected blocks as one outline: round all of them, with corners
  // that barely turn dropped so it stays a shape with a handful of points.
  function blocksOutline(blocks) {
    const on = blocks.filter((b) => b.on);
    if (!on.length) return [];
    const h = W.hullOf(on.flatMap((b) => b.pts));
    const keep = h.filter((q, i) => {
      const a = h[(i + h.length - 1) % h.length];
      const c = h[(i + 1) % h.length];
      const turn = Math.abs(Math.atan2(c[1] - q[1], c[0] - q[0]) - Math.atan2(q[1] - a[1], q[0] - a[0]));
      return Math.min(turn, 2 * Math.PI - turn) > 0.14 && Math.hypot(q[0] - a[0], q[1] - a[1]) > 12;
    });
    return (keep.length >= 3 ? keep : h).map((q) => [Math.round(q[0] * 10) / 10, Math.round(q[1] * 10) / 10]);
  }
  function cursorScreen() {
    const c = map.getContainer();
    return state.modality === "pad" || !mouse.over ? { x: c.clientWidth / 2, y: c.clientHeight / 2 } : mouse;
  }
  const cursorWorld = () => {
    const p = cursorScreen();
    return main.toWorld(p.x, p.y);
  };
  // An area as a circle: one click for the middle, one for how far out.
  // It comes out as a shape with corners like any other, so it can be pulled
  // about afterwards; the point is to get something on the map quickly.
  const CIRCLE_PTS = 12;
  const circleOf = (c, e) => {
    const r = Math.max(8, Math.hypot(e.x - c[0], e.y - c[1]));
    return Array.from({ length: CIRCLE_PTS }, (_, i) => [c[0] + Math.sin((i / CIRCLE_PTS) * 2 * Math.PI) * r, c[1] + Math.cos((i / CIRCLE_PTS) * 2 * Math.PI) * r]);
  };
  function togglePickCircle() {
    const pk = state.pick;
    if (!pk || pk.kind !== "polygon") return;
    pk.circle = !pk.circle;
    // The first point you had becomes the middle.
    if (pk.circle) pk.pts.length = Math.min(pk.pts.length, 1);
    GCS.ui.update();
  }
  function addPickPoint(p = cursorWorld(), { finish = false } = {}) {
    const pk = state.pick;
    if (!pk) return;
    if (pk.kind === "paint" || pk.kind === "steer") return; // the press that began this click has already done it
    if (pk.kind === "blocks") {
      // The smallest block under the click, so a pitch inside a park can be
      // picked by itself.
      const hit = pk.blocks.filter((b) => W.inPoly(b.pts, p.x, p.y)).sort((a, b) => a.size - b.size)[0];
      if (hit) hit.on = !hit.on;
      return GCS.ui.update();
    }
    if (pk.circle) {
      if (!pk.pts.length) pk.pts.push([p.x, p.y]);
      else {
        pk.pts = circleOf(pk.pts[0], p);
        pk.circle = false;
        return confirmPick();
      }
      return GCS.ui.update();
    }
    // Alt (Option) + click: this is the last corner, close it up. The shape
    // on screen is already drawn closed, so this is just not having to reach
    // for Enter.
    if (finish) {
      pk.pts.push([p.x, p.y]);
      const need = pk.kind === "line" ? 2 : 3;
      if (pk.pts.length >= need) return confirmPick();
      return GCS.ui.update();
    }
    // Clicking near the first point closes an area, or makes a line a
    // closed loop (a perimeter).
    if ((pk.kind === "polygon" || pk.kind === "line") && pk.pts.length >= 3) {
      const a = main.project(...pk.pts[0]);
      const b = main.project(p.x, p.y);
      if (Math.hypot(a.x - b.x, a.y - b.y) < 12) {
        if (pk.kind === "line") pk.closed = true;
        return confirmPick();
      }
    }
    pk.pts.push([p.x, p.y]);
    GCS.ui.update();
  }
  function undoPickPoint() {
    const pk = state.pick;
    if (pk?.kind === "steer") {
      W.steerOutward(W.area(pk.area), { dir: null });
      toast("Searching all round again");
      return GCS.ui.update();
    }
    if (pk?.kind === "paint") {
      const u = pk.undo.pop();
      if (u?.stroke) pk.strokes.pop();
      else if (u?.at) pk.at = u.at;
      else if (u) pk.r = u.r;
      return GCS.ui.update();
    }
    pk?.pts.pop();
    GCS.ui.update();
  }
  function confirmPick(point) {
    const pk = state.pick;
    if (!pk) return;
    if (pk.kind === "point") {
      state.pick = null;
      GCS.ui.update();
      return pk.cb(point ?? cursorWorld());
    }
    if (pk.kind === "steer") {
      state.pick = null;
      return GCS.ui.update();
    }
    if (pk.kind === "paint") {
      const shape = paintOutline(pk);
      if (shape.length < 3) return toast("Nothing is painted", "warn");
      state.pick = null;
      GCS.ui.update();
      return pk.cb(shape);
    }
    if (pk.kind === "blocks") {
      const shape = blocksOutline(pk.blocks);
      if (shape.length < 3) return toast("Pick at least one block", "warn");
      state.pick = null;
      GCS.ui.update();
      return pk.cb(shape);
    }
    if (pk.circle) {
      if (!pk.pts.length) return toast("Click the middle of the circle first", "warn");
      pk.pts = circleOf(pk.pts[0], cursorWorld());
      pk.circle = false;
    }
    const need = pk.kind === "line" ? 2 : 3;
    if (pk.pts.length < need) return toast(`At least ${need} points`, "warn");
    state.pick = null;
    GCS.ui.update();
    if (pk.closed) pk.pts.closed = true;
    pk.cb(pk.pts);
  }
  function cancelPick() {
    const steer = state.pick?.kind === "steer";
    state.pick = null;
    if (!steer) toast("Cancelled");
    GCS.ui.update();
  }

  // ---- Mouse on the map -------------------------------------------------------------

  map.on("mousemove", (e) => {
    mouse.x = e.point.x;
    mouse.y = e.point.y;
    mouse.over = true;
    mouse.buttons = e.originalEvent.buttons;
    hoverCursor();
  });
  map.getContainer().addEventListener("mouseleave", () => (mouse.over = false));
  window.addEventListener("pointerup", () => (mouse.buttons = 0));

  // The cursor says what a click would do: a pointer over something you can
  // select (robot, task), a crosshair while picking a point, line or area,
  // and MapLibre's grab hand otherwise. Re-run each frame, since robots move
  // under a still mouse.
  let hoverCur = "";
  function hoverCursor() {
    let c = "";
    if (state.mode === "overview" && mouse.over && !mouse.buttons && !entering) {
      if (state.pick?.kind === "paint") c = paintSpace ? "grab" : nearPaintCentre(mouse.x, mouse.y) ? "move" : nearPaintEdge(mouse.x, mouse.y) ? "ew-resize" : "crosshair";
      else if (state.pick) c = "crosshair";
      else if (main.handleAt(mouse.x, mouse.y)) c = "move";
      else if (main.robotAt(mouse.x, mouse.y) || main.markAt(mouse.x, mouse.y) || main.contactAt(mouse.x, mouse.y) || main.areaAt(mouse.x, mouse.y)) c = "pointer";
    }
    if (c !== hoverCur) map.getCanvas().style.cursor = hoverCur = c;
  }
  map.on("click", (e) => {
    if (state.mode !== "overview" || entering) return;
    const w = main.toWorld(e.point.x, e.point.y);
    if (state.pick) return state.pick.kind === "point" ? confirmPick(w) : addPickPoint(w, { finish: e.originalEvent.altKey });
    if (dragged) return (dragged = false);
    const r = main.robotAt(e.point.x, e.point.y);
    // A click on the selected robot lets go of it; that's how to have
    // nothing selected. If it only has its glow left (its details were put
    // away by a click on the map), the click brings the details back.
    if (r) return e.originalEvent.shiftKey ? toggleGroup(r) : select(state.selected === r.id && state.detail ? null : r.id);
    // Clicking the selected one lets go of it, the same as a robot or a task.
    const m = main.markAt(e.point.x, e.point.y);
    if (m) return selectMark(state.selectedMark === m.id ? null : m.id);
    const t = main.contactAt(e.point.x, e.point.y);
    if (t) return selectTarget(state.selectedTarget === t ? null : t);
    const a = main.areaAt(e.point.x, e.point.y);
    // A click on the selected task lets go of it, as with a robot.
    if (a) return selectArea(state.selectedArea === a.id ? null : a.id);
    // Empty map: the last robot clicked stays selected (it keeps its glow)
    // but its details go away, out of the way of the map.
    state.detail = false;
    selectArea(null);
    selectMark(null);
    selectTarget(null);
  });
  map.on("dblclick", (e) => {
    // Double-click finishes a shape, as it does in most drawing tools. Both
    // clicks of it have already landed as points on the same spot: drop one.
    if (state.mode === "overview" && state.pick && state.pick.kind !== "point" && !state.pick.circle) {
      const pts = state.pick.pts;
      const n = pts.length;
      if (n >= 2) {
        const a = main.project(...pts[n - 1]);
        const b = main.project(...pts[n - 2]);
        if (Math.hypot(a.x - b.x, a.y - b.y) < 6) pts.pop();
      }
      if (pts.length >= (state.pick.kind === "line" ? 2 : 3)) confirmPick();
      return;
    }
    if (state.mode !== "overview" || state.pick) return;
    const r = main.robotAt(e.point.x, e.point.y);
    if (r) GCS.commands.run("robot.remote", { robot: r });
  });
  map.on("dragstart", () => (state.follow = null));

  // Painting: a press on the circle's edge drags it in or out, a press
  // anywhere else paints with the brush for as long as the button is down.
  // Space held gives the drag back to the map, to move it.
  let paintSpace = false;
  window.addEventListener("keydown", (e) => e.code === "Space" && ["paint", "steer"].includes(state.pick?.kind) && (paintSpace = true));
  window.addEventListener("keyup", (e) => e.code === "Space" && (paintSpace = false));
  const pxPerMetre = (at) => {
    const a = main.project(at.x, at.y);
    const b = main.project(at.x + 100, at.y);
    return Math.hypot(b.x - a.x, b.y - a.y) / 100;
  };
  function nearPaintEdge(sx, sy) {
    const pk = state.pick;
    if (pk?.kind !== "paint") return false;
    const c = main.project(pk.at.x, pk.at.y);
    return Math.abs(Math.hypot(sx - c.x, sy - c.y) - pk.r * pxPerMetre(pk.at)) < 9;
  }
  {
    const box = map.getContainer();
    let aiming = false;
    const world = (e) => {
      const b = box.getBoundingClientRect();
      return main.toWorld(e.clientX - b.left, e.clientY - b.top);
    };
    box.addEventListener(
      "pointerdown",
      (e) => {
        const pk = state.pick;
        if (e.button !== 0 || state.mode !== "overview" || pk?.kind !== "steer" || paintSpace || e.target !== map.getCanvas()) return;
        map.dragPan.disable();
        aiming = true;
        pk.aim = world(e);
      },
      true,
    );
    window.addEventListener("pointermove", (e) => aiming && state.pick?.kind === "steer" && (state.pick.aim = world(e)));
    window.addEventListener("pointerup", (e) => {
      if (!aiming) return;
      aiming = false;
      map.dragPan.enable();
      const pk = state.pick;
      const a = pk?.kind === "steer" && W.area(pk.area);
      if (!a?.outward) return;
      const w = pk.aim ?? world(e);
      pk.aim = null;
      const dir = { x: w.x - a.outward.x, y: w.y - a.outward.y };
      // A press on the marker itself says nothing about a direction.
      if (Math.hypot(dir.x, dir.y) < 15) return;
      W.steerOutward(a, { dir });
      const brg = (Math.round((Math.atan2(dir.x, dir.y) / D2R + 360) % 360 / 5) * 5) % 360;
      toast(`${a.id} leans toward ${String(brg).padStart(3, "0")}°`, "ok");
      GCS.ui.update();
    });
  }
  function nearPaintCentre(sx, sy) {
    const pk = state.pick;
    if (pk?.kind !== "paint") return false;
    const c = main.project(pk.at.x, pk.at.y);
    return Math.hypot(sx - c.x, sy - c.y) < 11;
  }
  {
    const box = map.getContainer();
    let paint = null;
    const at = (e) => {
      const b = box.getBoundingClientRect();
      return { sx: e.clientX - b.left, sy: e.clientY - b.top };
    };
    box.addEventListener(
      "pointerdown",
      (e) => {
        const pk = state.pick;
        if (e.button !== 0 || state.mode !== "overview" || pk?.kind !== "paint" || paintSpace) return;
        // Not the zoom buttons or anything else standing on the map.
        if (e.target !== map.getCanvas()) return;
        const { sx, sy } = at(e);
        map.dragPan.disable();
        if (nearPaintCentre(sx, sy)) {
          // The dot in the middle moves the whole circle.
          pk.undo.push({ at: { ...pk.at } });
          paint = { centre: true };
        } else if (nearPaintEdge(sx, sy)) {
          pk.undo.push({ r: pk.r });
          paint = { edge: true };
        } else {
          const w = main.toWorld(sx, sy);
          const st = { r: BRUSHES[pk.brush], erase: pk.erase, pts: [[w.x, w.y]] };
          pk.strokes.push(st);
          pk.undo.push({ stroke: true });
          paint = { st };
        }
      },
      true,
    );
    window.addEventListener("pointermove", (e) => {
      const pk = state.pick;
      if (!paint || pk?.kind !== "paint") return;
      const { sx, sy } = at(e);
      const w = main.toWorld(sx, sy);
      if (paint.centre) pk.at = { x: w.x, y: w.y };
      else if (paint.edge) pk.r = Math.max(30, Math.hypot(w.x - pk.at.x, w.y - pk.at.y));
      else {
        const last = paint.st.pts[paint.st.pts.length - 1];
        if (Math.hypot(w.x - last[0], w.y - last[1]) > 3) paint.st.pts.push([w.x, w.y]);
      }
    });
    window.addEventListener("pointerup", () => {
      if (!paint) return;
      paint = null;
      map.dragPan.enable();
      GCS.ui.update();
    });
  }

  // Editing the selected task's shape by dragging its handles.
  let dragged = false;
  {
    const box = map.getContainer();
    let drag = null;
    box.addEventListener(
      "pointerdown",
      (e) => {
        if (e.button !== 0 || state.mode !== "overview" || state.pick) return;
        const a = W.area(state.selectedArea);
        const b = box.getBoundingClientRect();
        const hd = a && main.handleAt(e.clientX - b.left, e.clientY - b.top);
        if (!hd) return;
        map.dragPan.disable();
        if (hd.mid) {
          // Dragging a midpoint inserts a vertex there.
          a.geom.pts.splice(hd.i + 1, 0, [hd.x, hd.y]);
          drag = { a, i: hd.i + 1, inserted: true };
        } else drag = { a, i: hd.i };
        state.dragHandle = hd;
        dragged = true; // swallow the click that ends this
      },
      true,
    );
    window.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const b = box.getBoundingClientRect();
      const w = main.toWorld(e.clientX - b.left, e.clientY - b.top);
      const g = drag.a.geom;
      if (g.type === "point") [g.x, g.y] = [w.x, w.y];
      else g.pts[drag.i] = [w.x, w.y];
      drag.moved = true;
      main.refresh();
    });
    window.addEventListener("pointerup", () => {
      if (!drag) return;
      const { a, moved, inserted, i } = drag;
      drag = null;
      state.dragHandle = null;
      map.dragPan.enable();
      setTimeout(() => (dragged = false), 0);
      if (!moved) {
        if (inserted) a.geom.pts.splice(i, 1);
        return;
      }
      W.reshapeArea(a, a.geom);
      main.refresh();
      toast(`${a.id} ${a.name}: shape changed`);
    });
  }

  function deleteVertex(a, hd) {
    const g = a?.geom;
    if (!g?.pts) return;
    const min = g.type === "area" || g.closed ? 3 : 2;
    if (g.pts.length <= min) return toast(`A ${g.type === "area" ? "survey area" : "patrol"} needs at least ${min} points`, "warn");
    g.pts.splice(hd.i, 1);
    W.reshapeArea(a, g);
    main.refresh();
    toast(`${a.id}: point removed`);
  }

  // Right-click (without dragging: right-drag rotates the map) opens the
  // palette on whatever is there: a robot, a task, or the point.
  {
    const box = map.getContainer();
    let down = null;
    box.addEventListener("contextmenu", (e) => e.preventDefault());
    box.addEventListener("pointerdown", (e) => e.button === 2 && (down = { x: e.clientX, y: e.clientY }));
    box.addEventListener("pointerup", (e) => {
      if (e.button !== 2 || !down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4;
      down = null;
      if (moved || state.mode !== "overview") return;
      if (state.pick) return state.pick.kind === "point" ? cancelPick() : undoPickPoint();
      const b = box.getBoundingClientRect();
      const sx = e.clientX - b.left;
      const sy = e.clientY - b.top;
      const hd = main.handleAt(sx, sy);
      if (hd && !hd.mid) return deleteVertex(W.area(state.selectedArea), hd);
      const r = main.robotAt(sx, sy);
      if (r) {
        select(r.id);
        return GCS.palette.open({ scope: { robot: r } });
      }
      const m = main.markAt(sx, sy);
      if (m) {
        selectMark(m.id);
        return GCS.palette.open({ scope: { mark: m, point: { x: m.x, y: m.y } } });
      }
      const t = main.contactAt(sx, sy);
      const ts = t && targetScope(t);
      if (ts) {
        selectTarget(t);
        return GCS.palette.open({ scope: ts });
      }
      const a = main.areaAt(sx, sy);
      if (a) {
        selectArea(a.id);
        return GCS.palette.open({ scope: { op: a } });
      }
      GCS.palette.open({ scope: { point: main.toWorld(sx, sy) } });
    });
  }

  // Remote: the mouse on the camera picture works as it does on the map.
  // Left-drag grabs the picture (it moves with the mouse); right-drag turns
  // the camera the way you drag, as right-drag rotates and tilts the map; a
  // right-click without dragging opens the robot's actions.
  {
    const hud = $("hud");
    let look = null;
    hud.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.button !== 2) return;
      look = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, button: e.button };
      hud.setPointerCapture(e.pointerId);
    });
    hud.addEventListener("pointermove", (e) => {
      if (!look || state.mode !== "remote" || state.observing) return;
      const r = W.robot(state.possessed);
      const k = (state.precision ? 0.0012 : 0.003) / (r.zoom ?? 1);
      const sign = look.button === 2 ? 1 : -1;
      W.holdCamera(r);
      r.hdg += sign * (e.clientX - look.x) * k;
      r.gimbal = clamp(r.gimbal - sign * (e.clientY - look.y) * k * 40, -90, 20);
      look.x = e.clientX;
      look.y = e.clientY;
    });
    hud.addEventListener("pointerup", (e) => {
      const l = look;
      look = null;
      if (!l || l.button !== 2 || e.button !== 2) return;
      if (Math.hypot(e.clientX - l.x0, e.clientY - l.y0) > 4) return;
      const r = W.robot(state.possessed);
      if (r) GCS.palette.open({ scope: { robot: r } });
    });
    hud.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  $("modality").onclick = () => GCS.commands.run("input.preview");
  $("theme").onclick = () => GCS.commands.run("view.theme");

  // Day (light, for sunlight) or dark (for low light). Remembered.
  function setTheme(t) {
    state.theme = t;
    localStorage.setItem("gcs-theme", t);
    document.body.dataset.theme = t;
    // OpenBridge has four palettes; ours map onto them: day is day or
    // bright, dark is dusk or night. The brilliance menu picks within that.
    const light = state.palette === "day" || state.palette === "bright";
    if (light !== (t === "day")) state.palette = t === "day" ? "day" : "dusk";
    localStorage.setItem("gcs-palette", state.palette);
    document.documentElement.dataset.obcTheme = state.palette;
    main.setTheme(t);
    mini.setTheme(t);
    if (GCS.app) GCS.ui.update();
  }
  setTheme(state.theme);

  // An OpenBridge palette (day | bright | dusk | night), from its brilliance menu.
  function setPalette(p) {
    state.palette = p;
    setTheme(p === "day" || p === "bright" ? "day" : "dark");
  }
  // Visual style, for comparing designs: the mockup's own, or OpenBridge's
  // (css/openbridge.css). Colours and theme logic are unchanged underneath.
  function setLook(l, { remember = true } = {}) {
    state.look = l;
    if (remember) localStorage.setItem("gcs-style", l);
    document.body.dataset.look = l;
  }
  setLook(state.look, { remember: false });

  // ---- Frame loop --------------------------------------------------------------------

  let last = performance.now();
  let uiT = 0;
  let thumbT = 0;
  let thumbI = 0;

  function frame(now) {
    const dt = clamp((now - last) / 1000, 0, 0.05);
    last = now;

    const pad = GCS.input.pollPad(dt);
    const modal = GCS.palette.isOpen() || GCS.ui.helpOpen();
    const keys = modal ? null : GCS.input.keyAxes();
    const sticks = modal ? null : pad;

    if (state.mode === "overview" && !entering) {
      const px = (keys?.panX ?? 0) + (sticks?.lx ?? 0);
      const py = (keys?.panY ?? 0) - (sticks?.ly ?? 0);
      if (px || py) {
        state.follow = null;
        map.panBy([px * 700 * dt, -py * 700 * dt], { duration: 0 });
      }
      const rot = (keys?.rot ?? 0) + (sticks?.rx ?? 0);
      if (rot) map.setBearing(map.getBearing() + rot * 80 * dt);
      const tilt = (keys?.tilt ?? 0) + (sticks ? sticks.rt - sticks.lt : 0);
      if (tilt) map.setPitch(clamp(map.getPitch() + tilt * 60 * dt, 0, 80));
      if (sticks?.ry) map.setZoom(map.getZoom() - sticks.ry * 1.6 * dt);
      if (state.follow && !map.isMoving()) {
        const r = W.robot(state.follow) ?? W.trackable(state.follow);
        if (r) map.setCenter(ll(r));
      }
      if (state.pick) state.pick.cursor = cursorWorld();
      hoverCursor();
    }

    // Sticks to the robot you're flying (Mode 2: left = climb/yaw, right = move).
    const mi = W.manualInput;
    if (state.mode === "remote" && !state.observing) {
      mi.fwd = clamp((keys?.fwd ?? 0) - (sticks?.ry ?? 0), -1, 1);
      mi.right = clamp((keys?.right ?? 0) + (sticks?.rx ?? 0), -1, 1);
      mi.up = clamp((keys?.up ?? 0) - (sticks?.ly ?? 0), -1, 1);
      mi.yaw = clamp((keys?.yaw ?? 0) + (sticks?.lx ?? 0), -1, 1);
      mi.gimbal = clamp((keys?.gimbal ?? 0) + (sticks ? sticks.rt - sticks.lt : 0), -1, 1);
    } else {
      mi.fwd = mi.right = mi.up = mi.yaw = mi.gimbal = 0;
    }

    W.step(dt, { me: state.me, precision: state.precision });
    render(dt);

    uiT += dt;
    if (uiT > 0.2) {
      uiT = 0;
      GCS.ui.update();
    }
    requestAnimationFrame(frame);
  }

  function render(dt) {
    // Camera thumbnails, round-robin, for the map labels and roster.
    thumbT += dt;
    if (thumbT > 0.1) {
      thumbT = 0;
      const r = W.robots[thumbI++ % W.robots.length];
      if (!r.thumb) {
        r.thumb = document.createElement("canvas");
        r.thumb.width = 112 * dpr();
        r.thumb.height = 70 * dpr();
      }
      thumbRenderer.setPixelRatio(dpr());
      thumbRenderer.setSize(112, 70, false);
      GCS.fpv.renderView(thumbRenderer, r, 112, 70);
      r.thumb.getContext("2d").drawImage(thumbRenderer.domElement, 0, 0, r.thumb.width, r.thumb.height);
    }

    // Thermal is a camera some aircraft carry, not a filter on any picture:
    // step from one that has it to one that does not and you are back in
    // daylight, with the setting kept for when you step back.
    const seenBy = state.mode === "remote" ? W.robot(state.possessed) : null;
    const ndviNow = state.cam === "ndvi" && !!seenBy?.ndvi;
    const irNow = (state.cam === "ir" && !!seenBy?.thermal) || ndviNow;
    const palNow = ndviNow ? "ndvi" : state.irPalette;
    document.body.classList.toggle("ir", irNow);

    if (state.mode === "overview") {
      const { ctx } = main.update(state, dt);
      drawCamp(ctx);
      drawSensors(ctx);
      drawPaint(ctx);
      drawSteer(ctx);
      drawCursor(ctx);
      const pr = W.robot(state.peek);
      $("pip").hidden = !pr;
      if (pr) {
        const { w, h } = sized(pipRenderer);
        // The peek shows whichever camera is chosen (I), if this one has it.
        const pipCam = state.cam === "ir" && pr.thermal ? "ir" : state.cam === "ndvi" && pr.ndvi ? "ndvi" : "eo";
        GCS.fpv.renderView(pipRenderer, pr, w, h, pipCam === "eo" ? {} : { ir: true, palette: pipCam === "ndvi" ? "ndvi" : state.irPalette });
        // A page served without the overlay canvas (an old index.html against
        // new scripts) shouldn't take the whole loop down with it.
        const phc = $("pip").querySelector(".pip-hud");
        if (phc) {
          const ph = fit(phc);
          ph.ctx.clearRect(0, 0, ph.w, ph.h);
          GCS.fpv.bareOverlay(ph.ctx, ph.w, ph.h, pr);
        }
        $("pip").querySelector(".pip-title").textContent =
          (pr.kind === "ptz" ? `${pr.name} · ${pr.mode} · ${pr.zoom.toFixed(1)}×` : `${pr.name} · ${pr.mode} · ${Math.round(pr.alt)} m`) +
          (pipCam === "ir" ? ` · THERMAL · ${GCS.fpv.IR_PALETTES[state.irPalette].name.toUpperCase()}` : pipCam === "ndvi" ? " · PLANT HEALTH" : "");
        $("pip").style.setProperty("--c", pr.color);
      }
    } else {
      const r = W.robot(state.possessed);
      const { w, h } = sized(fpvRenderer);
      GCS.fpv.renderView(fpvRenderer, r, w, h, { ir: irNow, palette: palNow });
      const hud = fit($("hud"));
      hud.ctx.clearRect(0, 0, hud.w, hud.h);
      state.hopFlash = Math.max(0, state.hopFlash - dt);
      const linkNoise = r.kind === "mu" && r.link < 45 ? (45 - r.link) / 45 : 0;
      // The video as H.264 over a bad link would decode it (the HUD on top stays clean).
      GCS.codec.apply(hud.ctx, fpvRenderer.domElement, hud.w, hud.h, Math.min(1, Math.max(linkNoise, state.hopFlash * 4)), dt);
      GCS.fpv.hud(hud.ctx, hud.w, hud.h, r, { ir: irNow, palette: palNow, precision: state.precision });
      if (state.hopFlash > 0) {
        hud.ctx.fillStyle = `rgba(0,0,0,${state.hopFlash * 2})`;
        hud.ctx.fillRect(0, 0, hud.w, hud.h);
      }
      mini.map.jumpTo({ center: ll(r), bearing: r.hdg / D2R, zoom: 16.3, pitch: 0 });
      mini.update(state, dt);
      $("pip").hidden = true;
    }
  }

  // The painted area: everything drawn solid on a spare canvas and laid on
  // the map once at a third strength, so strokes that overlap are no darker
  // than ones that do not.
  let wash = null;
  function drawPaint(ctx) {
    const pk = state.pick;
    if (pk?.kind !== "paint") return;
    const cv = ctx.canvas;
    wash ??= document.createElement("canvas");
    if (wash.width !== cv.width || wash.height !== cv.height) [wash.width, wash.height] = [cv.width, cv.height];
    const w = wash.getContext("2d");
    w.setTransform(1, 0, 0, 1, 0, 0);
    w.clearRect(0, 0, wash.width, wash.height);
    w.setTransform(ctx.getTransform());
    const k = pxPerMetre(pk.at);
    const c = main.project(pk.at.x, pk.at.y);
    w.fillStyle = w.strokeStyle = "#e03131";
    w.lineCap = w.lineJoin = "round";
    w.beginPath();
    w.arc(c.x, c.y, pk.r * k, 0, Math.PI * 2);
    w.fill();
    for (const st of pk.strokes) {
      const P = st.pts.map((q) => main.project(q[0], q[1]));
      w.globalCompositeOperation = st.erase ? "destination-out" : "source-over";
      w.beginPath();
      if (P.length === 1) {
        w.arc(P[0].x, P[0].y, st.r * k, 0, Math.PI * 2);
        w.fill();
      } else {
        w.lineWidth = st.r * 2 * k;
        w.moveTo(P[0].x, P[0].y);
        for (const q of P.slice(1)) w.lineTo(q.x, q.y);
        w.stroke();
      }
    }
    w.globalCompositeOperation = "source-over";
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 0.3;
    ctx.drawImage(wash, 0, 0);
    ctx.restore();
    // The circle's edge, which is the part that drags.
    ctx.save();
    ctx.strokeStyle = "#c92a2a";
    ctx.lineWidth = nearPaintEdge(mouse.x, mouse.y) && mouse.over ? 3.5 : 2;
    ctx.setLineDash([8, 5]);
    ctx.beginPath();
    ctx.arc(c.x, c.y, pk.r * k, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = "600 11px ui-monospace, monospace";
    ctx.fillStyle = "#c92a2a";
    ctx.fillText(GCS.util.fmtDist(pk.r), c.x + pk.r * k * 0.71 + 6, c.y - pk.r * k * 0.71 - 4);
    // The dot in the middle, which moves the circle.
    const hot = nearPaintCentre(mouse.x, mouse.y) && mouse.over;
    ctx.beginPath();
    ctx.arc(c.x, c.y, hot ? 7 : 5.5, 0, Math.PI * 2);
    ctx.fillStyle = "#fff";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  // Ground sensors, when a scenario has laid some out: a small diamond
  // with its name, grey while armed. A trip rings it for twenty seconds,
  // amber for one nobody can account for and blue for one TAK explains,
  // with the circle it could have been set off from.
  // The camp's structures, named once you are close enough to tell them
  // apart; from further out, one name for the lot.
  function drawCamp(ctx) {
    if (!W.snow || !W.buildings.length || state.mode !== "overview") return;
    const a = main.project(0, 0);
    const b = main.project(100, 0);
    const k = Math.hypot(b.x - a.x, b.y - a.y) / 100;
    if (k < 0.35) return;
    ctx.save();
    ctx.font = "600 10px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "center";
    const put = (text, x, y, dy) => {
      const c = main.project(x, y);
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(255,255,255,0.85)";
      ctx.strokeText(text, c.x, c.y + dy);
      ctx.fillStyle = "#3b454c";
      ctx.fillText(text, c.x, c.y + dy);
    };
    if (k < 2.2) put("Camp", 85, 8, -14);
    else for (const s of W.buildings) put(s.name, s.x, s.y, -8);
    ctx.restore();
  }

  function drawSensors(ctx) {
    if (!W.sensors.length || state.mode !== "overview") return;
    const k = (() => {
      const a = main.project(0, 0);
      const b = main.project(100, 0);
      return Math.hypot(b.x - a.x, b.y - a.y) / 100;
    })();
    ctx.save();
    ctx.font = "600 10px ui-monospace, monospace";
    for (const s of W.sensors) {
      const c = main.project(s.x, s.y);
      const since = s.t == null ? 1e9 : W.t - s.t;
      const live = since < 20 && (s.state === "tripped" || s.state === "friendly");
      const col = !live ? (s.state === "quiet" ? "#adb5bd" : "#6b7780") : s.state === "friendly" ? "#1c7ed6" : "#e8590c";
      if (live) {
        ctx.strokeStyle = col;
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(c.x, c.y, Math.max(8, s.range * k), 0, Math.PI * 2);
        ctx.stroke();
        const beat = (since % 1.6) / 1.6;
        ctx.globalAlpha = 0.7 * (1 - beat);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(c.x, c.y, 8 + beat * 26, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = col;
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(c.x, c.y - 6);
      ctx.lineTo(c.x + 6, c.y);
      ctx.lineTo(c.x, c.y + 6);
      ctx.lineTo(c.x - 6, c.y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      const label = live ? `${s.id} · ${s.state === "friendly" ? s.who : "tripped"}` : s.state === "quiet" ? `${s.id} · quiet` : s.id;
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(255,255,255,0.85)";
      ctx.strokeText(label, c.x + 9, c.y + 3.5);
      ctx.fillStyle = live ? col : "#3b454c";
      ctx.fillText(label, c.x + 9, c.y + 3.5);
    }
    ctx.restore();
  }

  // Which way: an arrow from where the search works outward from. Solid
  // for the way it leans now, dashed toward the pointer for the way a
  // click would set.
  function drawSteer(ctx) {
    const pk = state.pick;
    const a = pk?.kind === "steer" && W.area(pk.area);
    if (!a?.outward) return;
    const o = a.outward;
    const c = main.project(o.x, o.y);
    const arrow = (to, dashed) => {
      const g = Math.atan2(to.y - c.y, to.x - c.x);
      ctx.setLineDash(dashed ? [7, 5] : []);
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(to.x, to.y);
      ctx.lineTo(to.x - Math.cos(g - 0.4) * 14, to.y - Math.sin(g - 0.4) * 14);
      ctx.lineTo(to.x - Math.cos(g + 0.4) * 14, to.y - Math.sin(g + 0.4) * 14);
      ctx.closePath();
      ctx.fill();
    };
    ctx.save();
    ctx.lineCap = "round";
    if (o.dir) {
      ctx.strokeStyle = ctx.fillStyle = "#c92a2a";
      ctx.lineWidth = 4;
      arrow(main.project(o.x + o.dir.x * 160, o.y + o.dir.y * 160), false);
    }
    const tip = pk.aim ? main.project(pk.aim.x, pk.aim.y) : mouse.over && !paintSpace ? mouse : null;
    if (tip && Math.hypot(tip.x - c.x, tip.y - c.y) > 12) {
      ctx.strokeStyle = ctx.fillStyle = "rgba(201,42,42,0.6)";
      ctx.lineWidth = 2;
      arrow(tip, true);
    }
    ctx.restore();
  }

  function drawCursor(ctx) {
    const padCursor = state.modality === "pad";
    if (!padCursor && !state.pick) return;
    const { x: sx, y: sy } = cursorScreen();
    if (state.pick?.kind === "paint") {
      // The brush, at its real size on the ground.
      if (!padCursor && (!mouse.over || nearPaintEdge(sx, sy) || nearPaintCentre(sx, sy) || paintSpace)) return;
      const rub = state.pick.erase;
      ctx.strokeStyle = rub ? "#343a40" : "#c92a2a";
      ctx.lineWidth = 1.5;
      if (rub) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(sx, sy, Math.max(4, BRUSHES[state.pick.brush] * pxPerMetre(state.pick.at)), 0, Math.PI * 2);
      ctx.moveTo(sx - 4, sy);
      ctx.lineTo(sx + 4, sy);
      ctx.moveTo(sx, sy - 4);
      ctx.lineTo(sx, sy + 4);
      ctx.stroke();
      ctx.setLineDash([]);
      return;
    }
    ctx.strokeStyle = state.pick ? "#4cc3ff" : "rgba(255,255,255,0.85)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(sx, sy, state.pick ? 14 : 10, 0, Math.PI * 2);
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      ctx.moveTo(sx + dx * 6, sy + dy * 6);
      ctx.lineTo(sx + dx * 20, sy + dy * 20);
    }
    ctx.stroke();
    const from = state.pick?.kind === "point" ? state.pick.from : null;
    if (from) {
      const p0 = main.project(from.x, from.y);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = from.color;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(sx, sy);
      ctx.stroke();
      ctx.setLineDash([]);
      const p = main.toWorld(sx, sy);
      const d = Math.hypot(p.x - from.x, p.y - from.y);
      ctx.font = "600 11px ui-monospace, monospace";
      ctx.fillStyle = "#fff";
      ctx.fillText(from.kind === "ptz" ? GCS.util.fmtDist(d) : `${GCS.util.fmtDist(d)} · ~${Math.ceil(d / 11)} s`, sx + 18, sy - 14);
    }
  }

  GCS.app = {
    toast,
    snapshot,
    defaultRobot,
    select,
    selectArea,
    selectMark,
    rosterTab,
    clearSelection,
    toggleGroup,
    cycleSelection,
    selectAtCursor,
    fitAll,
    northUp,
    isTilted,
    toggleTilt,
    toggleFollow,
    toggleLayer,
    setBase,
    setTheme,
    setLook,
    setPalette,
    enterRemote,
    exitRemote,
    takeControls,
    cameraOnly,
    hop,
    hopBy,
    requestControl,
    reticlePoint,
    addMarker,
    nextAlert,
    cameraAuto,
    selectTarget,
    targetScope,
    toggleFollowTarget,
    jumpToAlert,
    ackAlert,
    pick,
    pickBlocks,
    pickPaint,
    pickSteer,
    // Where a point of the world is on the screen, for tests and tools.
    project: (x, y) => main.project(x, y),
    setBrush,
    toggleErase,
    paintDab,
    paintOutline,
    BRUSHES,
    BRUSH_NAMES,
    blocksOutline,
    centreOn,
    addPickPoint,
    togglePickCircle,
    undoPickPoint,
    confirmPick,
    cancelPick,
  };

  GCS.on("modality", () => {
    GCS.ui.update();
    GCS.palette.refresh();
  });
  GCS.ui.update();
  // Not if something is already being picked: a slow first load would pull
  // the map away from under a search area being painted.
  map.once("load", () => setTimeout(() => !state.pick && fitAll(), 50));
  setTimeout(() => toast("Ctrl+K or / for commands · ? for controls · plug in a controller any time"), 400);
  requestAnimationFrame(frame);
})();
