// Contact pins: the newer HUD design for things in the camera picture
// (from the "Contact pins on camera video" mockup). Each contact gets a ring
// on the ground for its horizontal accuracy (ce), a pole up to its height,
// and its icon on top, with a two-line label beside it. Contacts drawn close
// together merge, only with their own side; labels move apart; contacts out
// of shot get a chevron on the frame's edge with range and bearing.
//
// Rings sit on the ground (W.groundZ: the hill has height, the town is flat).
// Selected with the palette: "Dev: HUD style".

(function () {
  const W = GCS.world;
  const MIN_POLE = 44;
  const MERGE_PX = 56;
  const LH = 44; // a label's height
  // One blue for everything from TAK, the same as on the map.
  const TEAM = () => GCS.colors.tak;
  // Without a team: the affiliation's colour, as ATAK colours its frames.
  const AFF = { f: "#80e0ff", h: "#ff8080", u: "#ffff80", n: "#aaffaa", m: "#ff7ad9" };
  const AFF_NAME = { f: "friendly", h: "hostile", u: "unknown", n: "neutral", m: "markers" };
  const RANK = { h: 0, u: 1, n: 2, m: 2, f: 3 };
  const colourOf = (c) => (c.team ? TEAM() : AFF[c.aff ?? "f"]);
  const rankOf = (c) => (c.team ? 3 : RANK[c.aff ?? "f"]);
  const MONO = "'JetBrains Mono', ui-monospace, monospace";
  // Decluttering, for a picture full of contacts (see "Dev: traffic flood"):
  const UNKNOWN_LABELS = 8; // in shot, only the nearest unknowns get a label
  const EDGE_BUCKET = 30; // out of shot, contacts within this many degrees share a chevron
  const kindOf = (c) => (c.team ? "team" : (c.aff ?? "f"));

  // ---- Who's out there, as contacts ----------------------------------------

  function contacts(self) {
    const out = [];
    // The TAK team carries the friendly ground unit symbol, the same one
    // as on the map (GCS.MIL), on its team-coloured ring and pole. It was a
    // plain disc, the one contact in the picture without a symbol.
    // The TAK team: a disc in the team colour with the member's role letter
    // in it, the way ATAK draws other TAK users (TL team lead, FO forward
    // observer, + medic and so on; a plain team member has none).
    for (const p of W.tak) out.push({ ref: p.id, name: p.id, kind: "ground", x: p.x, y: p.y, agl: 0, vouched: false, ce: 5, team: true, role: p.role });
    for (const car of W.cars) out.push({ ref: car.id, name: "CONVOY", kind: "ground", x: car.x, y: car.y, agl: 0, vouched: true, ce: 4, aff: "f", sidc: "SFGPEVA---" });
    for (const r of W.robots) {
      if (r === self) continue;
      if (r.kind === "ptz") out.push({ ref: r.id, name: r.name.toUpperCase(), kind: "air", x: r.x, y: r.y, agl: r.alt, vouched: true, ce: 1, aff: "f", sidc: "SFGPUUS---", mast: true, gz: r.gz, robot: true });
      else out.push({ ref: r.id, name: r.name.toUpperCase(), kind: r.alt > 0.5 ? "air" : "ground", x: r.x, y: r.y, agl: r.alt, vouched: true, ce: 2, aff: "f", sidc: "SFAPMHQ---", gz: r.gz, robot: true });
    }
    for (const d of W.detections) {
      const stale = W.t - d.t > W.DET_FADE;
      out.push({ ref: d.id, name: `${d.kind.toUpperCase()} ${d.id}`, kind: "ground", x: d.x, y: d.y, agl: 0, vouched: true, ce: stale ? 12 : 6, aff: "u", stale, det: d.car ? "vehicle" : d.kind === "Animal" ? "animal" : "person", sidc: d.kind === "Vessel" ? GCS.MIL.vessel : d.car ? GCS.MIL.vehicle : GCS.MIL.person, note: `${Math.round(d.conf * 100)}%${stale ? ", stale" : ""}` });
    }
    for (const m of W.markers) out.push({ name: m.label, kind: "ground", x: m.x, y: m.y, agl: 0, vouched: true, ce: 3, aff: "m" });
    return out;
  }

  // ---- Symbols ---------------------------------------------------------------

  const symbols = new Map();
  function symbolImage(sidc) {
    if (!window.ms) return null;
    // Friendly symbols carry our TAK blue, as on the map.
    const key = `${sidc}|${GCS.colors.tak}`;
    if (!symbols.has(key)) {
      const img = new Image();
      const colorMode = window.ms.ColorMode("rgb(255,161,255)", GCS.colors.tak, "rgb(255,128,128)", "rgb(170,255,170)", "rgb(255,255,128)");
      let svg = new window.ms.Symbol(sidc, { size: 26, colorMode }).asSVG();
      // The same figure the map stamps inside an unidentified person's frame.
      if (sidc === GCS.MIL.person && GCS.map.FIGURE) svg = svg.replace("</svg>", `<path d="${GCS.map.FIGURE}" fill="black"/></svg>`);
      // And the hull it stamps inside a vessel's.
      if (sidc === GCS.MIL.vessel && GCS.map.HULL) svg = svg.replace("</svg>", `<path d="${GCS.map.HULL}" fill="black"/></svg>`);
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      symbols.set(key, img);
    }
    const img = symbols.get(key);
    return img.complete && img.naturalWidth ? img : null;
  }

  // ---- Drawing ---------------------------------------------------------------

  // Called by the HUD with its camera (see fpv.js: toCam, proj, NEAR).
  // A broken ring around what a camera is following: the picture should say
  // what it is holding on to, not leave you working it out from which thing
  // stays in the middle. Lent to the peek window, which has no HUD of its own.
  function followRing(g, x, y, r = 26) {
    for (const pass of [0, 1]) {
      g.strokeStyle = pass ? "#ffffff" : "rgba(0,0,0,0.75)";
      g.lineWidth = pass ? 2.4 : 5;
      for (const a of [0, 1, 2, 3]) {
        g.beginPath();
        g.arc(x, y, r, a * (Math.PI / 2) + 0.28, (a + 1) * (Math.PI / 2) - 0.28);
        g.stroke();
      }
    }
  }

  // One contact drawn at a screen point: its symbol, or a team disc with
  // the role letter, plus a count badge when several are merged into one.
  function countBadge(g, bx, by, n) {
    g.beginPath();
    g.arc(bx, by, 10, 0, 2 * Math.PI);
    g.fillStyle = "white";
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = "black";
    g.stroke();
    g.fillStyle = "black";
    g.font = `600 13px ${MONO}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(String(n), bx, by + 1);
    g.textAlign = "start";
    g.textBaseline = "alphabetic";
  }

  // In the camera view a detection is drawn as what it is, not as a framed
  // symbol. The frame carries affiliation, which for a detection is always
  // "unknown", and at pin size the frame is all you see: a rounded box with
  // a speck in it reads as a tick box. Here the colour carries affiliation
  // and the silhouette carries the type. The map keeps the full symbols,
  // where friendly aircraft, TAK contacts and detections sit side by side
  // and the frame is how you tell them apart.
  // Both paths are in milsymbol's own 200-unit grid, so the figure is the
  // same one the map stamps inside the frame.
  const CAR = "M70,52 L130,52 Q141,52 142,63 L147,120 Q148,148 130,148 L70,148 Q52,148 53,120 L58,63 Q59,52 70,52 Z M75,67 L125,67 L128,97 L72,97 Z";
  // Sized by how tall it should actually be on screen. Scaling by the
  // viewBox instead drew the figure at twelve pixels, which is a speck in
  // the peek window: the shape has to be read, not just noticed.
  // Low, long, four legs and a tail: at pin size the only thing that has to
  // read is "that is not a person".
  const DOG = "M62,112 L138,112 Q146,112 146,120 L146,132 Q146,140 138,140 L132,140 L132,158 L120,158 L120,140 L80,140 L80,158 L68,158 L68,140 L62,140 Q54,140 54,132 L54,120 Q54,112 62,112 Z M138,112 L150,98 L162,98 L160,112 Q156,118 148,118 Z M54,120 L38,106 L34,112 L48,126 Z";
  const GLYPH = { person: { span: 61, cy: 97 }, vehicle: { span: 96, cy: 100 }, animal: { span: 60, cy: 128 } };
  function detGlyph(g, x, y, which, colour, px) {
    const spec = GLYPH[which] ?? GLYPH.person;
    const k = px / spec.span;
    const path = new Path2D(which === "vehicle" ? CAR : which === "animal" ? DOG : GCS.map.FIGURE);
    g.save();
    // transform, not setTransform. setTransform replaces the whole matrix,
    // including the device-pixel-ratio scale the canvas was set up with, so
    // on a 2x display this one glyph was drawn through a 1x matrix and
    // landed at half its screen position: up and to the left of everything
    // else, by more the further it was from the corner. Invisible on a 1x
    // screen, which is where it was being checked.
    g.transform(k, 0, 0, k, x - 100 * k, y - spec.cy * k);
    g.lineJoin = "round";
    g.strokeStyle = "rgba(0,0,0,0.85)";
    g.lineWidth = 11;
    g.stroke(path);
    g.fillStyle = colour;
    g.fill(path);
    g.restore();
  }

  function icon(g, [x, y], c) {
      if (c.det && GCS.map?.FIGURE) {
        detGlyph(g, x, y, c.det, c.stale ? "#9d9d8c" : AFF.u, c.count ? 32 : 28);
        if (c.count) countBadge(g, x + 14, y - 14, c.count);
        return;
      }
      const img = c.sidc && symbolImage(c.sidc);
      if (img) {
        g.drawImage(img, x - img.width / 2, y - img.height / 2);
        if (c.count) countBadge(g, x + img.width / 2 - 2, y - img.height / 2 + 2, c.count);
        return;
      }
      const rad = c.team || c.count ? 16 : 13;
      g.beginPath();
      g.arc(x, y, rad, 0, 2 * Math.PI);
      g.fillStyle = colourOf(c);
      g.fill();
      g.lineWidth = 2.5;
      g.strokeStyle = "black";
      g.stroke();
      const middle = (t, size) => {
        g.fillStyle = "black";
        g.font = `700 ${size}px ${MONO}`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(t, x, y + 1);
        g.textAlign = "start";
        g.textBaseline = "alphabetic";
      };
      // A teammate's disc carries their role letter; several of them merged
      // carry the count in a badge on the corner instead, so a letter in the
      // middle always means the role.
      if (c.team && c.role) middle(c.role, c.role.length > 2 ? 12 : 16);
      if (c.count && c.team) {
        const bx = x + rad - 3;
        const by = y - rad + 3;
        g.beginPath();
        g.arc(bx, by, 10, 0, 2 * Math.PI);
        g.fillStyle = "white";
        g.fill();
        g.lineWidth = 2;
        g.strokeStyle = "black";
        g.stroke();
        g.fillStyle = "black";
        g.font = `600 13px ${MONO}`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(String(c.count), bx, by + 1);
        g.textAlign = "start";
        g.textBaseline = "alphabetic";
      } else if (c.count) middle(String(c.count), 15);
    }

  // The peek window has no HUD of its own. It gets the symbols alone: no
  // labels, no poles, no merging, just what is where and which one is being
  // followed, so a glance at the corner says as much as the big view does.
  function drawBare(g, w, h, self, cam, { toCam, proj, NEAR }) {
    // The peek is a small window whose whole job is saying what this one
    // camera is on. When it is following something, that is all it draws:
    // marking every contact in frame put symbols on people this aircraft is
    // not tasked with, and with the subject hidden under a tree the only
    // symbol you could see belonged to somebody else, which reads as the
    // marker being in the wrong place. (The full camera view now leaves out
    // the contacts nobody is interested in too.)
    const all = contacts(self);
    const only = self.track ? all.filter((c) => c.ref === self.track) : null;
    for (const c of only?.length ? only : all) {
      const z = W.groundZ(c.x, c.y) + (c.agl || 0);
      const v = toCam(cam, c.x, c.y, z + 1);
      if (!v || v[2] < NEAR) continue;
      const p = proj(cam, v);
      if (!p || p[0] < 8 || p[0] > w - 8 || p[1] < 8 || p[1] > h - 8) continue;
      // The symbol stands above the subject, with nothing joining the two: a
      // stem is another line drawn across the thing you are watching, and
      // the ring below already says where the subject is. It used to be
      // projected from a point two metres over their head, which is more
      // correct and which reads as unrelated when the subject is hidden: a
      // symbol and a ring that belong to the same contact have to look like
      // it, so the symbol hangs off the ring rather than off its own
      // geometry.
      // The peek draws no task geometry, so in the small window the symbol
      // floated with nothing under it: against dark ground a person is
      // invisible and the symbol looks unrelated to anything. The subject of
      // this camera's own follow gets the ring the big view's task circle
      // gives it, in the task's colour, and nothing else does.
      if (c.ref && c.ref === self.track) {
        // A detection is a fix, not the subject. While the camera is seeing
        // them the two are the same place; the moment it loses them the mark
        // stays where it last had them and the subject walks on, so the ring
        // has to stop claiming to be on anybody. Solid means being seen now,
        // broken and grey means this is where it last was, with the age.
        const d = W.mark?.(c.ref) ?? null;
        const age = d ? W.t - d.t : 0;
        const cold = age > 2.5;
        const a = W.area(self.area);
        g.setLineDash(cold ? [5, 4] : []);
        g.strokeStyle = "rgba(0,0,0,0.6)";
        g.lineWidth = 4;
        g.beginPath();
        g.ellipse(p[0], p[1], cold ? 15 + Math.min(22, age) : 15, cold ? 9 + Math.min(13, age * 0.6) : 9, 0, 0, Math.PI * 2);
        g.stroke();
        g.strokeStyle = cold ? "#9d9d8c" : a && !a.covered ? GCS.colors.taskOpen : GCS.colors.taskCovered;
        g.lineWidth = 2;
        g.stroke();
        g.setLineDash([]);
        if (cold) {
          g.font = `600 11px ${MONO}`;
          g.textAlign = "center";
          g.lineWidth = 3;
          g.strokeStyle = "rgba(0,0,0,0.75)";
          const s2 = `last seen ${Math.round(age)} s ago`;
          g.strokeText(s2, p[0], p[1] + 26 + Math.min(13, age * 0.6));
          g.fillStyle = "#d8d8c8";
          g.fillText(s2, p[0], p[1] + 26 + Math.min(13, age * 0.6));
          g.textAlign = "start";
        }
      }
      icon(g, [p[0], p[1] - 34], c);
    }
  }

  function draw(g, w, h, self, cam, { toCam, proj, NEAR }) {
    const local = (x, y, z) => toCam(cam, x, y, z); // [right, up, forward]
    const P = (x, y, z) => {
      const v = local(x, y, z);
      return v[2] < NEAR ? null : proj(cam, v);
    };
    let ink = TEAM;
    const tint = (a) => {
      const v = parseInt(ink.slice(1), 16);
      return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${a})`;
    };

    // A world polygon clipped at the near plane, then projected.
    function projPoly(pts) {
      const out = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[(i + pts.length - 1) % pts.length];
        const b = pts[i];
        const fa = local(...a)[2];
        const fb = local(...b)[2];
        if (fa >= NEAR !== fb >= NEAR) {
          const t = (NEAR * 1.001 - fa) / (fb - fa);
          out.push(P(...a.map((v, k) => v + t * (b[k] - v))));
        }
        if (fb >= NEAR) out.push(P(...b));
      }
      return out.filter(Boolean);
    }
    function projSeg(A, B) {
      const fa = local(...A)[2];
      const fb = local(...B)[2];
      if (fa < NEAR && fb < NEAR) return null;
      if (fa < NEAR || fb < NEAR) {
        const t = (NEAR * 1.001 - fa) / (fb - fa);
        const M = A.map((v, k) => v + t * (B[k] - v));
        if (fa < NEAR) A = M;
        else B = M;
      }
      return [P(...A), P(...B)];
    }

    function ring(x, y, z, ce) {
      const pts = [];
      for (let i = 0; i < 72; i++) {
        const a = (i / 72) * 2 * Math.PI;
        pts.push([x + ce * Math.cos(a), y + ce * Math.sin(a), z]);
      }
      const r2 = projPoly(pts);
      if (r2.length < 3) return;
      g.beginPath();
      g.moveTo(...r2[0]);
      r2.forEach((p) => g.lineTo(...p));
      g.closePath();
      g.fillStyle = tint(0.1);
      g.fill();
      g.lineJoin = "round";
      g.strokeStyle = "rgba(0,0,0,0.85)";
      g.lineWidth = 9;
      g.stroke();
      g.strokeStyle = ink;
      g.lineWidth = 5;
      g.stroke();
    }
    // A pole; dashed when the ground it stands on is our guess, not the contact's word.
    function pole(a, b, assumed) {
      g.lineCap = "butt";
      g.setLineDash(assumed ? [7, 5] : []);
      g.strokeStyle = "black";
      g.lineWidth = 9;
      g.beginPath();
      g.moveTo(...a);
      g.lineTo(...b);
      g.stroke();
      g.strokeStyle = ink;
      g.lineWidth = 5;
      g.stroke();
      g.setLineDash([]);
    }
    // What this camera is following, so the view can say which one it is.
    const followedRef = () => self.track ?? null;
    function labelWidth(c, line2) {
      g.font = `600 16px ${MONO}`;
      const w1 = g.measureText(c.name).width;
      g.font = `13px ${MONO}`;
      const w2 = g.measureText(line2).width;
      return Math.max(w1, w2) + 16;
    }
    function labelAt(bx, by, lw, c, line2) {
      g.textAlign = "start";
      g.fillStyle = "rgba(0,0,0,0.72)";
      g.fillRect(bx, by, lw, LH);
      g.fillStyle = colourOf(c);
      g.font = `600 16px ${MONO}`;
      g.fillText(c.name, bx + 8, by + 18);
      g.fillStyle = "white";
      g.font = `13px ${MONO}`;
      g.fillText(line2, bx + 8, by + 36);
    }
    const hits = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const inFrame = (r) => r.x >= 4 && r.y >= 4 && r.x + r.w <= w - 4 && r.y + r.h <= h - 4;
    // The HUD's own furniture, which labels keep clear of: the banner, hop bar
    // and minimap (DOM, over the canvas), and what the HUD draws itself.
    const reserved = [
      { x: w / 2 - 230, y: 0, w: 460, h: 95 }, // heading tape
      { x: 0, y: h - 95, w: 240, h: 95 }, // battery, link, sensor
      { x: w - 70, y: h / 2 - 170, w: 70, h: 340 }, // gimbal scale
      { x: w / 2 - 300, y: h / 2 - 60, w: 600, h: 120 }, // instruments around the reticle
    ];
    const hud = g.canvas.getBoundingClientRect();
    for (const id of ["remote-banner", "hopbar", "minimap"]) {
      const el = document.getElementById(id);
      if (!el || el.hidden || !el.offsetParent) continue;
      const b = el.getBoundingClientRect();
      if (b.width && b.height) reserved.push({ x: b.left - hud.left - 6, y: b.top - hud.top - 6, w: b.width + 12, h: b.height + 12 });
    }
    // Chevrons for things out of shot sit inside this frame, clear of the
    // heading tape at the top and the hop bar at the bottom.
    const EDGE = { l: 12, r: 12, t: 100, b: 110 };
    const free = (r, taken) => inFrame(r) && !taken.some((t) => hits(r, t));
    function leader([x, y], r) {
      const lx = Math.max(r.x, Math.min(x, r.x + r.w));
      const ly = Math.max(r.y, Math.min(y, r.y + r.h));
      g.strokeStyle = "rgba(0,0,0,0.7)";
      g.lineWidth = 3.5;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(lx, ly);
      g.stroke();
      g.strokeStyle = "white";
      g.lineWidth = 1.5;
      g.stroke();
    }
    // Where an out-of-shot contact is, as words: bearing off the camera's heading.
    const hfov = 2 * Math.atan(w / 2 / cam.fpx);
    function whereText(p) {
      let rel = Math.atan2(p.c.x - cam.px, p.c.y - cam.py) - self.hdg;
      rel = Math.atan2(Math.sin(rel), Math.cos(rel)) * (180 / Math.PI);
      if (Math.abs(rel) > 150) return "behind";
      if (Math.abs(rel) * 2 > (hfov * 180) / Math.PI) return `${Math.round(Math.abs(rel))}° ${rel > 0 ? "right" : "left"}`;
      return local(...p.world)[1] > 0 ? "above" : "below";
    }
    function offscreen(p, taken) {
      const v = local(...p.world);
      let dx = v[0];
      let dy = -v[1];
      if (v[2] <= 0 && Math.hypot(dx, dy) < 1e-6) dy = 1;
      const m = Math.hypot(dx, dy) || 1;
      dx /= m;
      dy /= m;
      const cx = w / 2;
      const cy = h / 2;
      const t = Math.min(
        dx > 0 ? (w - EDGE.r - cx) / dx : dx < 0 ? (EDGE.l - cx) / dx : Infinity,
        dy > 0 ? (h - EDGE.b - cy) / dy : dy < 0 ? (EDGE.t - cy) / dy : Infinity,
      );
      const ex = cx + dx * t;
      const ey = cy + dy * t;
      const line2 = `${p.lo != null && p.hi - p.lo > 5 ? `${p.lo}–${p.hi}` : Math.round(p.rng)} m, ${whereText(p)}`;
      const lw = labelWidth(p.c, line2);
      const bx0 = Math.max(8, Math.min(w - 8 - lw, ex - dx * (26 + lw / 2) - lw / 2));
      const by0 = Math.max(8, Math.min(h - 8 - LH, ey - dy * (26 + LH / 2) - LH / 2));
      const along = Math.abs(dx) > Math.abs(dy) ? [0, 1] : [1, 0];
      let r = { x: bx0, y: by0, w: lw, h: LH };
      for (let k = 1; k < 16 && !free(r, taken); k++) {
        const s = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (along[1] ? LH + 6 : lw + 6);
        r = { x: bx0 + along[0] * s, y: by0 + along[1] * s, w: lw, h: LH };
      }
      taken.push(r);
      g.save();
      g.translate(ex, ey);
      g.rotate(Math.atan2(dy, dx));
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(-18, -11);
      g.lineTo(-18, 11);
      g.closePath();
      g.fillStyle = colourOf(p.c);
      g.fill();
      g.strokeStyle = "black";
      g.lineWidth = 2;
      g.stroke();
      g.restore();
      labelAt(r.x, r.y, lw, p.c, line2);
    }

    // One contact: ring, pole, where its icon goes.
    function contact(c) {
      ink = colourOf(c);
      const rng = Math.hypot(c.x - cam.px, c.y - cam.py);
      const ground = c.gz ?? W.groundZ(c.x, c.y);
      let line2 = `${Math.round(rng)} m`;
      if (!c.stale) ring(c.x, c.y, ground, c.ce);
      const base = P(c.x, c.y, ground);
      const realTop = c.kind === "air" ? ground + c.agl : ground;
      const world = [c.x, c.y, realTop];
      let top = null;
      let poleAt = null;
      const assumed = c.kind === "ground" && !c.vouched;
      if (base) {
        let tip = P(c.x, c.y, realTop + 0.001) ?? base;
        // Up on screen: along the projected vertical, stretched to MIN_POLE px.
        const up = P(c.x, c.y, ground + 1);
        let dx = up ? up[0] - base[0] : 0;
        let dy = up ? up[1] - base[1] : -1;
        let len = Math.hypot(dx, dy);
        // Looking straight down, the world's vertical barely projects, and at
        // the middle of the frame it has no direction at all: the marker then
        // went anywhere, including on top of the thing it marks. Fall back to
        // up the screen, which always clears the subject.
        if (len < 1.5) [dx, dy, len] = [0, -1, 1];
        dx /= len;
        dy /= len;
        const L = Math.hypot(tip[0] - base[0], tip[1] - base[1]);
        if (L < MIN_POLE) tip = [base[0] + dx * MIN_POLE, base[1] + dy * MIN_POLE];
        // An aircraft's symbol was drawn at the aircraft, so one drone
        // watching another saw the marker and not the drone. Lift it clear
        // and let the pole run up to it.
        if (c.kind === "air") tip = [tip[0] + dx * 26, tip[1] + dy * 26];
        // Nothing is drawn between a detection and its symbol: a stem is one
        // more line across the thing being watched, and the task's own
        // circle already marks where the subject is. Everything else keeps
        // its pole, starting above the subject rather than at its feet.
        const clear = P(c.x, c.y, realTop + (c.kind === "air" ? 1.2 : 2.2)) ?? base;
        poleAt = c.det ? null : [clear, tip];
        top = tip;
      } else top = P(...world);
      if (c.kind === "air") line2 += c.mast ? `, mast ${Math.round(c.agl)} m` : `, ${Math.round(c.agl)} m up`;
      else if (!c.vouched) line2 += ", height ?";
      if (c.note) line2 += `, ${c.note}`;
      return { c, top, line2, world, rng, poleAt, assumed };
    }

    const mean = (pts) => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
    const inView = (p) => p.top && p.top[0] >= 0 && p.top[0] <= w && p.top[1] >= 0 && p.top[1] <= h;
    // Close icons become one pin with a count, only within a side.
    function mergePins(pins) {
      const groups = [];
      for (const p of pins.filter(inView).sort((a, b) => a.rng - b.rng)) {
        const near = groups.find((grp) => grp.kind === kindOf(p.c) && Math.hypot(grp.top[0] - p.top[0], grp.top[1] - p.top[1]) < MERGE_PX);
        if (near) {
          near.members.push(p);
          near.top = mean(near.members.map((m) => m.top));
        } else groups.push({ members: [p], top: p.top, kind: kindOf(p.c) });
      }
      const merged = groups.map(({ members, kind }) => {
        if (members.length === 1) return members[0];
        const ranges = members.map((m) => m.rng);
        const bases = members.filter((m) => m.poleAt).map((m) => m.poleAt[0]);
        const tips = members.filter((m) => m.poleAt).map((m) => m.poleAt[1]);
        const top = tips.length ? mean(tips) : mean(members.map((m) => m.top));
        const lo = Math.round(Math.min(...ranges));
        const hi = Math.round(Math.max(...ranges));
        return {
          c:
            kind === "team"
              ? { name: `${members.length} contacts`, team: true, role: members[0].c.role, count: members.length, ref: members.find((m) => m.c.ref === followedRef())?.c.ref }
              : { name: `${members.length} ${AFF_NAME[kind]}`, aff: kind, sidc: members[0].c.sidc, count: members.length, stale: members.every((m) => m.c.stale), ref: members.find((m) => m.c.ref === followedRef())?.c.ref },
          top,
          rng: Math.min(...ranges),
          world: members[0].world,
          line2: `${lo}–${hi} m` + (members.some((m) => m.line2.includes("height ?")) ? ", height ?" : ""),
          poleAt: bases.length ? [mean(bases), top] : null,
          assumed: members.every((m) => m.assumed),
        };
      });
      return [...merged, ...pins.filter((p) => !inView(p))];
    }

    // Out of shot: stale ones are dropped; the rest, by side and roughly the
    // same bearing, share one chevron with a count and a range span.
    function bucketOffscreen(off) {
      const buckets = new Map();
      for (const p of off) {
        if (p.c.stale) continue;
        let rel = Math.atan2(p.c.x - cam.px, p.c.y - cam.py) - self.hdg;
        rel = (Math.atan2(Math.sin(rel), Math.cos(rel)) * 180) / Math.PI;
        const vert = Math.abs(rel) * 2 < (hfov * 180) / Math.PI ? (local(...p.world)[1] > 0 ? "up" : "down") : "";
        const key = `${p.c.count ? "g" : ""}${kindOf(p.c)}|${vert}|${Math.round(rel / EDGE_BUCKET)}`;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(p);
      }
      return [...buckets.values()].map((ms) => {
        if (ms.length === 1) return ms[0];
        const n = ms.reduce((s, m) => s + (m.c.count ?? 1), 0);
        const kind = kindOf(ms[0].c);
        const near = ms.reduce((a, b) => (a.rng < b.rng ? a : b));
        const ranges = ms.map((m) => m.rng);
        return {
          ...near,
          c: { ...(kind === "team" ? { team: true, role: near.c.role } : { aff: kind, sidc: near.c.sidc }), name: `${n} ${kind === "team" ? "contacts" : AFF_NAME[kind]}`, count: n, x: near.c.x, y: near.c.y },
          lo: Math.round(Math.min(...ranges)),
          hi: Math.round(Math.max(...ranges)),
        };
      });
    }

    // Icons, then labels: hostiles and unknowns first, then nearest first;
    // each takes the first clear spot, with a leader when it moved.
    function placeLabels(pins) {
      const on = [];
      const off = [];
      for (const p of pins) (inView(p) ? on : off).push(p);
      const taken = [...reserved, ...on.map((p) => ({ x: p.top[0] - 15, y: p.top[1] - 15, w: 30, h: 30 }))];
      for (const p of on) {
        icon(g, p.top, p.c);
        // No ring: the follow task draws its own circle round the subject,
        // and two circles on one person is one circle too many.
      }
      let unknowns = 0;
      for (const p of [...on].sort((a, b) => rankOf(a.c) - rankOf(b.c) || a.rng - b.rng)) {
        // Icon only: stale ones, and unknowns past the label budget.
        if (p.c.stale) continue;
        if (p.c.aff === "u" && !p.c.team && ++unknowns > UNKNOWN_LABELS) continue;
        const [x, y] = p.top;
        const lw = labelWidth(p.c, p.line2);
        const spots = [
          [x + 22, y - 22],
          [x - 22 - lw, y - 22],
          [x + 22, y - 70],
          [x + 22, y + 26],
          [x - 22 - lw, y - 70],
          [x - 22 - lw, y + 26],
        ];
        for (let k = 2; k <= 9; k++) spots.push([x + 22, y - 22 + k * (LH + 4)], [x + 22, y - 22 - k * (LH + 4)], [x - 22 - lw, y - 22 + k * (LH + 4)]);
        let i = 0;
        let r = { x: spots[0][0], y: spots[0][1], w: lw, h: LH };
        const j = spots.findIndex(([sx, sy]) => free({ x: sx, y: sy, w: lw, h: LH }, taken));
        // Nowhere clear: no label rather than one on top of another.
        if (j < 0 && rankOf(p.c) > 0) continue;
        if (j > 0) {
          i = j;
          r = { x: spots[j][0], y: spots[j][1], w: lw, h: LH };
        }
        taken.push(r);
        if (i > 0) leader(p.top, r);
        labelAt(r.x, r.y, lw, p.c, p.line2);
      }
      for (const p of bucketOffscreen(off)) offscreen(p, taken);
    }

    g.save();
    // Of the things the cameras have found, only the ones somebody has
    // taken an interest in: what this camera is following, and anything a
    // task is on. Every person and dog in frame used to get a ring and a
    // symbol, which in a park is a picture of rings, and the one that
    // mattered was no easier to find than the rest. The TAK team, the convoy
    // and markers you dropped are still all drawn.
    const wanted = new Set(W.areas.filter((a) => a.geom.type === "object").map((a) => a.geom.ref));
    if (self.track) wanted.add(self.track);
    const all = contacts(self)
      .filter((c) => !c.det || wanted.has(c.ref))
      // The other robots are off unless asked for ("Robots in the camera
      // view" in the layers): in a search, half a dozen aircraft working
      // the same park were most of what was drawn on the picture.
      .filter((c) => !c.robot || GCS.state.layers.camrobots)
      .sort((a, b) => Math.hypot(b.x - cam.px, b.y - cam.py) - Math.hypot(a.x - cam.px, a.y - cam.py));
    // Too far to matter: nothing past 2.5 km.
    const pins = mergePins(all.filter((c) => Math.hypot(c.x - cam.px, c.y - cam.py) < 2500).map(contact));
    for (const p of [...pins].sort((a, b) => b.rng - a.rng)) {
      if (!p.poleAt) continue;
      ink = colourOf(p.c);
      pole(...p.poleAt, p.assumed);
    }
    placeLabels(pins);
    g.restore();
  }

  GCS.pins = { draw, drawBare, followRing };
})();
