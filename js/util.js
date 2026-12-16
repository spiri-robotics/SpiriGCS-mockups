// Shared namespace and helpers. No build step: every file is a classic script
// that adds to window.GCS, so index.html opens straight from disk.
//
// Conventions used everywhere:
//   world coordinates are metres, x east, y north, z up, origin at the map centre;
//   headings are radians clockwise from north, so the direction is (sin h, cos h);
//   gimbal pitch is degrees, negative is down.

window.GCS = window.GCS || {};

GCS.util = {
  D2R: Math.PI / 180,
  clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
  lerp: (a, b, t) => a + (b - a) * t,

  // Small seeded PRNG (mulberry32), so the mock world is the same every load.
  rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  },

  angDiff(a, b) {
    let d = (b - a) % (2 * Math.PI);
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    return d;
  },

  wrap360: (deg) => ((deg % 360) + 360) % 360,

  dist: (a, b) => Math.hypot(a.x - b.x, a.y - b.y),

  el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  },

  fmtClock(s) {
    s = Math.floor(s);
    const m = Math.floor(s / 60);
    return `T+${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  },

  fmtDist(m) {
    return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
  },

  // Colours as [r, g, b]; mix and stringify.
  mix: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
  rgb: (c, alpha = 1) =>
    alpha === 1
      ? `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`
      : `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${alpha})`,
  hex(h) {
    const n = parseInt(h.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  },

  // A canvas sized to its element at the device pixel ratio. Returns a 2D
  // context already scaled so drawing is in CSS pixels; w and h are CSS pixels.
  fit(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h, dpr };
  },
};

// Everything that happens (alerts, toasts, selection changes) goes over one bus.
GCS.bus = new EventTarget();
GCS.emit = (name, detail) => GCS.bus.dispatchEvent(new CustomEvent(name, { detail }));
GCS.on = (name, fn) => GCS.bus.addEventListener(name, (e) => fn(e.detail));

// ---- Map colours by role ---------------------------------------------------
//
// Every colour on the map that carries a meaning, in one place, so a palette
// can be tried as a whole ("Dev: colours…" opens a panel of pickers; see
// js/colors.js). GCS.colors holds the palette in use.
GCS.COLOR_ROLES = [
  ["friend", "Drone icon", "Every drone"],
  ["camera", "Fixed camera icon", "Every fixed camera"],
  ["landed", "Landed drone", ""],
  ["task", "Mode: patrol, survey", "Text; outline too with 'every mode' outlines"],
  ["directed", "Mode: follow, orbit, track", "Text; outline too with 'every mode' outlines"],
  ["hold", "Outline: free", "Holding with no task, a scanning camera"],
  ["home", "Outline: returning", "Returning, landing"],
  ["manual", "Outline: flown by hand", "Also another operator's name"],
  ["warn", "Dot: warning", "Battery under 25%, weak link"],
  ["crit", "Dot: critical", "Battery under 15%"],
  ["detection", "Detections", "People and vehicles found"],
  ["marker", "Markers", "Points you dropped"],
  ["tak", "TAK ground team, convoy", "Everything arriving over the TAK bridge"],
  ["taskCovered", "Task: a robot is on it", "The badge on the map"],
  ["taskOpen", "Task: nothing on it", "The badge on the map"],
  ["selected", "Selected robot's glow", ""],
];
GCS.PALETTES = {
  // Mid-century modern, retro-futurist: turquoise, avocado, lavender,
  // flamingo, burnt orange, vermilion, cream. Saturated enough for sunlight.
  "Atomic": {
    friend: "#3fc1c9",
    camera: "#1e4f8a",
    landed: "#8c8577",
    task: "#9aab23",
    directed: "#3f6fb5",
    hold: "#f2e6c9",
    home: "#a685e2",
    manual: "#f08ca3",
    warn: "#e8742b",
    crit: "#d9432f",
    detection: "#f9dc5c",
    marker: "#a35c93",
    tak: "#4db5ff",
    taskCovered: "#43b98c",
    taskOpen: "#e2a33c",
    selected: "#ffffff",
  },
  // What the mockup had before the palette work.
  Before: {
    friend: "#80e0ff",
    camera: "#80e0ff",
    landed: "#69717a",
    task: "#3fd13f",
    directed: "#6b8cff",
    hold: "#d0d6dc",
    home: "#ffb547",
    manual: "#ff7ad9",
    warn: "#ffb547",
    crit: "#ff5d5d",
    detection: "#ffe14d",
    marker: "#ff7ad9",
    tak: "#3ee0e0",
    taskCovered: "#7cf0c0",
    taskOpen: "#ffb547",
    selected: "#ffffff",
  },
};
GCS.colors = { ...GCS.PALETTES["Atomic"] };
try {
  const saved = JSON.parse(localStorage.getItem("gcs-colours") ?? "{}");
  // The selection was a cream circle before it was a yellow glow.
  // (then yellow, too close to the detections; then chartreuse; now white).
  if (["#fff8e7", "#ffd23f", "#c9f23a"].includes(saved.selected)) delete saved.selected;
  // Returning was mustard, too close to the burnt-orange warning dot.
  if (saved.home === "#d6951a") delete saved.home;
  // The TAK team and convoy were a deep teal, too dull to find.
  if (saved.tak === "#1f8a8a") delete saved.tak;
  Object.assign(GCS.colors, saved);
} catch {}
// Dark or light text, whichever reads on a fill.
GCS.util.inkOn = (hex) => {
  const [r, g, b] = GCS.util.hex(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? "#10242b" : "#ffffff";
};

