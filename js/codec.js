// A cheap stand-in for H.264 over a bad radio link: what the operator sees
// when packets go missing, instead of analogue-style static. Applied to the
// rendered camera frame, under the HUD (the HUD is drawn by the client, so
// it stays clean).
//
// What it imitates:
//   - Low bitrate: the encoder starves, so the picture goes soft and blocky
//     (whole frame, scaled by how bad the link is).
//   - Lost slices: a run of 16 px macroblocks in raster order goes missing.
//     The decoder conceals it with the last frame, and every following
//     P-frame predicts from that wrong picture, so the damage smears and
//     drifts with stale motion, sometimes with green/pink chroma garbage,
//     and bleeds into neighbours that reference it.
//   - Keyframes (IDR, every 2 s): everything snaps clean at once. A lost
//     keyframe means waiting for the next one.
//   - Dropped frames: on a very bad link the picture stutters and freezes.
//
// Cost: two offscreen canvases and a few drawImage calls per damaged row.

(function () {
  const MB = 16;
  const GOP = 2; // s between keyframes
  const views = new WeakMap();
  const canvas = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });

  function view(key, w, h) {
    let v = views.get(key);
    const cols = Math.ceil(w / MB);
    const rows = Math.ceil(h / MB);
    if (!v || v.w !== w || v.h !== h) {
      v = {
        w,
        h,
        cols,
        rows,
        out: canvas(w, h),
        ref: canvas(w, h),
        small: canvas(1, 1),
        // Per macroblock: 0 clean, else the id of the slice that broke it.
        bad: new Uint16Array(cols * rows),
        slices: [null], // id → { mx, my, chroma }
        sinceIdr: Math.random() * GOP,
        frozen: 0,
        primed: false,
      };
      views.set(key, v);
    }
    return v;
  }

  // A Poisson-ish count of events this frame at `rate` per second.
  const events = (rate, dt) => {
    let n = 0;
    let p = rate * dt;
    while (p > 0) {
      if (Math.random() < Math.min(1, p)) n++;
      p -= 1;
    }
    return n;
  };

  function loseSlice(v, amt) {
    const id = v.slices.length < 65535 ? v.slices.length : 1;
    const s = 2 + amt * 4;
    v.slices[id] = { mx: (Math.random() - 0.5) * s, my: (Math.random() - 0.5) * s * 0.6, chroma: Math.random() < 0.25 };
    // A slice is a run of macroblocks in raster order, often a row or more.
    const start = Math.floor(Math.random() * v.bad.length);
    const len = Math.floor(v.cols * (0.3 + Math.random() * (1 + amt * 4)));
    for (let i = start; i < Math.min(v.bad.length, start + len); i++) v.bad[i] = id;
  }

  // Damage spreads: blocks predicted from a broken neighbour break too.
  function bleed(v, amt, dt) {
    const p = amt * 0.6 * dt;
    if (p <= 0) return;
    const { cols, bad } = v;
    for (let i = bad.length - 1; i >= 0; i--) {
      if (!bad[i] || Math.random() > p) continue;
      const j = Math.random() < 0.5 ? i + 1 : i + cols;
      if (j < bad.length && (j % cols !== 0 || j === i + cols)) bad[j] = bad[i];
    }
  }

  // ctx: the HUD context (CSS px); src: the rendered camera canvas, read in
  // the same frame it was drawn; amt: 0 (clean) to 1 (barely usable).
  function apply(ctx, src, w, h, amt, dt, key = src) {
    w = Math.round(w);
    h = Math.round(h);
    if (!w || !h) return;
    const v = view(key, w, h);
    const damaged = v.bad.some((b) => b);
    if (amt <= 0.01 && !damaged && !(v.frozen > 0)) {
      v.primed = false; // a clean stream: show the real thing, and forget it
      return;
    }

    v.sinceIdr += dt;
    // Keyframe: clean slate, unless that one was lost too.
    if (v.sinceIdr >= GOP) {
      v.sinceIdr = 0;
      if (Math.random() > amt * 0.5) {
        v.bad.fill(0);
        v.slices.length = 1;
        v.frozen = 0;
      }
    }

    // Whole frames dropped: hold the last one.
    if (v.frozen > 0) v.frozen -= dt;
    else if (amt > 0.5 && events((amt - 0.5) * 3, dt)) v.frozen = 0.1 + Math.random() * 0.5 * amt;
    if (v.frozen > 0 && v.primed) {
      ctx.drawImage(v.ref, 0, 0, w, h);
      return;
    }

    for (let n = events(amt * 5, dt); n > 0; n--) loseSlice(v, amt);
    bleed(v, amt, dt);

    const { out, ref } = v;
    const g = out.getContext("2d");

    // Starved bitrate: soft, then blocky on top.
    if (amt > 0.05) {
      const k = 1 / (1 + amt * 5);
      const sw = Math.max(1, Math.round(w * k));
      const sh = Math.max(1, Math.round(h * k));
      if (v.small.width !== sw || v.small.height !== sh) Object.assign(v.small, { width: sw, height: sh });
      const sg = v.small.getContext("2d");
      sg.imageSmoothingEnabled = true;
      sg.drawImage(src, 0, 0, sw, sh);
      g.imageSmoothingEnabled = true;
      g.drawImage(v.small, 0, 0, w, h);
      // Flat 16 px blocks, blended in as the link gets worse.
      const bw = Math.ceil(w / MB);
      const bh = Math.ceil(h / MB);
      sg.drawImage(src, 0, 0, bw, bh);
      g.globalAlpha = Math.min(0.55, amt * 0.7);
      g.imageSmoothingEnabled = false;
      g.drawImage(v.small, 0, 0, bw, bh, 0, 0, bw * MB, bh * MB);
      g.globalAlpha = 1;
    } else g.drawImage(src, 0, 0, w, h);

    // Lost blocks: concealed from the last frame, shifted by stale motion,
    // one drawImage per run of a row broken by the same slice.
    if (v.primed) {
      const { cols, rows, bad, slices } = v;
      g.imageSmoothingEnabled = false;
      for (let r = 0; r < rows; r++) {
        let c = 0;
        while (c < cols) {
          const id = bad[r * cols + c];
          if (!id) {
            c++;
            continue;
          }
          let e = c + 1;
          while (e < cols && bad[r * cols + e] === id) e++;
          const s = slices[id] ?? { mx: 0, my: 0 };
          const x = c * MB;
          const y = r * MB;
          const rw = (e - c) * MB;
          g.drawImage(ref, x - s.mx, y - s.my, rw, MB, x, y, rw, MB);
          if (s.chroma) {
            g.fillStyle = Math.random() < 0.5 ? "rgba(40,200,90,0.10)" : "rgba(220,60,200,0.08)";
            g.fillRect(x, y, rw, MB);
          }
          c = e;
        }
      }
    }

    // This frame is the next one's reference.
    v.out = ref;
    v.ref = out;
    v.primed = true;
    ctx.drawImage(out, 0, 0, w, h);
  }

  GCS.codec = { apply };
})();
