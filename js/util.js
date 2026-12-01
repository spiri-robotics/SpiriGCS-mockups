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
