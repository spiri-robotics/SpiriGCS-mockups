// Tasks as data. A task is a live SpiriSynq object at tasks/<id>, owned by
// the task server (see W.packages in world.js); the GCS holds a mirror. Here
// it's shown, copied, pasted and edited as YAML:
//
//   topic: tasks/TK-1          which object
//   type: tactical/watch       <package>/<task>; fixed for a running task
//   owner: task-server
//   spec:                      what the operator asks for: editable
//     name, where, robots, altitude_m, relieve_at_pct, ends, paused
//   status:                    what the server reports: read-only, ignored on apply
//
// `where` is one of point / line / perimeter / area (lon, lat pairs, WGS84)
// or follow (the id of something that moves). The spec is the whole desired
// state: a field left out goes back to its default.
//
// The data view is a panel over the map: live while you're not editing it,
// frozen once you type, with Apply sending the spec to the task server
// (mocked: it applies at once). Copy and paste work on the map too (Ctrl+C
// with a task selected, Ctrl+V), several tasks at once as a multi-document
// YAML stream.

(function () {
  const W = GCS.world;
  const { el, fmtClock } = GCS.util;
  const S = () => GCS.state;
  const toast = (t, level) => GCS.ui.toast(t, level);

  const r6 = (v) => Math.round(v * 1e6) / 1e6;
  const LL = (x, y) => GCS.map.ll(x, y).map(r6);
  const XY = ([lon, lat]) => GCS.map.xy([lon, lat]);
  const DEFAULTS = {
    alt: { watch: 40, patrol: 40, survey: 60, follow: 35 },
    keep: { watch: "until removed", patrol: "until removed", survey: "until done", follow: "until removed" },
    relieveAt: 30,
  };
  const WHERE_KEYS = { watch: ["point"], patrol: ["line", "perimeter"], survey: ["area"], follow: ["follow"] };
  const SPEC_KEYS = ["name", "where", "robots", "altitude_m", "relieve_at_pct", "ends", "paused"];
  const TOP_KEYS = ["topic", "type", "owner", "spec", "status"];

  // ---- Task → data ------------------------------------------------------

  function where(a) {
    const g = a.geom;
    if (g.type === "point") return { point: LL(g.x, g.y) };
    if (g.type === "line") return { [g.closed ? "perimeter" : "line"]: g.pts.map((p) => LL(p[0], p[1])) };
    if (g.type === "area") return { area: g.pts.map((p) => LL(p[0], p[1])) };
    return { follow: g.ref };
  }

  function spec(a) {
    return {
      name: a.name,
      where: where(a),
      robots: [...a.robots],
      altitude_m: a.alt,
      relieve_at_pct: a.relieveAt,
      ends: a.keep,
      // What the operator asked for: a pause forced by a missing package isn't.
      paused: !!a.paused && !a.pausedByPackage,
    };
  }

  function status(a) {
    const members = a.robots.map(W.robot);
    const ids = (role) => members.filter((r) => r.role === role).map((r) => r.id);
    const st = { summary: a.status, covered: !!a.covered, runner: a.noRunner ? "none: package not installed" : "task-server" };
    st.on_station = ids("station");
    st.en_route = ids("relief");
    st.cameras = ids("camera");
    if (a.kind === "survey") st.progress_pct = Math.round(a.progress * 100);
    st.since = fmtClock(Math.max(0, a.created));
    return st;
  }

  const toObj = (a) => ({ topic: `tasks/${a.id}`, type: W.typeOf(a.kind), owner: "task-server", spec: spec(a), status: status(a) });

  function toYaml(a) {
    const doc = new YAML.Document(toObj(a));
    doc.commentBefore = ` ${a.id} ${a.name}: a SpiriSynq object owned by the task server.\n Edit spec and Apply; coordinates are [lon, lat].`;
    const p = doc.contents.items.find((p) => p.key.value === "status");
    p.key.spaceBefore = true;
    p.key.commentBefore = " Read-only: reported by the task server, ignored on apply.";
    return dump(doc);
  }
  // Short lists (a coordinate, the robots) on one line.
  function dump(doc) {
    YAML.visit(doc, {
      Seq(_, n) {
        if (n.items.every((i) => YAML.isScalar(i))) n.flow = true;
      },
    });
    return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
  }
  const toYamlAll = (as) => as.map(toYaml).join("---\n");

  // ---- Data → task --------------------------------------------------------

  const fail = (msg) => {
    throw new Error(msg);
  };
  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
  const unknown = (o, allowed, where) => {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) fail(`${where}: unknown field "${k}" (expected ${allowed.join(", ")})`);
  };

  // Parse a YAML stream (one or more documents) into plain objects.
  function parse(text) {
    const docs = YAML.parseAllDocuments(text);
    if (!Array.isArray(docs)) fail("Not YAML");
    const out = [];
    for (const d of docs) {
      const e = d.errors[0];
      if (e) fail(`YAML, line ${e.linePos?.[0]?.line ?? "?"}: ${e.message.split("\n")[0]}`);
      const o = d.toJS();
      if (o != null) out.push(o);
    }
    if (!out.length) fail("Nothing to read");
    return out;
  }

  function coord(v, what) {
    if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => typeof n === "number" && isFinite(n))) fail(`${what}: expected [lon, lat], got ${JSON.stringify(v)}`);
    if (Math.abs(v[0]) > 180 || Math.abs(v[1]) > 90) fail(`${what}: ${JSON.stringify(v)} isn't a [lon, lat]`);
    const p = XY(v);
    const km = Math.hypot(p.x, p.y) / 1000;
    if (km > 25) fail(`${what}: ${JSON.stringify(v)} is ${Math.round(km)} km from the operating area${Math.abs(v[0]) < 90 && Math.abs(v[1]) > 60 ? " (lat and lon swapped?)" : ""}`);
    return [p.x, p.y];
  }
  function coords(v, what, min) {
    if (!Array.isArray(v) || v.length < min) fail(`${what}: needs at least ${min} [lon, lat] points`);
    return v.map((c, i) => coord(c, `${what} point ${i + 1}`));
  }

  // Check a task object and turn it into what W.addArea and apply() need.
  function validate(o, { forId } = {}) {
    if (!isObj(o)) fail("A task is a mapping with type and spec");
    unknown(o, TOP_KEYS, "task");
    if (typeof o.type !== "string" || !o.type.includes("/")) fail(`type: expected <package>/<task>, like tactical/watch`);
    const [pkg, kind] = o.type.split("/");
    const P = W.packages[pkg];
    if (!P) fail(`type: no task package "${pkg}" (installed: ${Object.keys(W.packages).filter((p) => W.packages[p].installed).join(", ")})`);
    if (!P.tasks.includes(kind)) fail(`type: the ${P.name} package has no "${kind}" task (it has ${P.tasks.join(", ")})`);
    const inst = W.taskInstalled(kind);
    if (inst !== true) fail(`type: ${inst}`);
    if (forId && o.topic != null && o.topic !== `tasks/${forId}`) fail(`topic: this is tasks/${forId}; to make another task, paste it as new`);
    const s = o.spec ?? {};
    if (!isObj(s)) fail("spec: expected a mapping");
    unknown(s, SPEC_KEYS, "spec");

    // Fields left out take their defaults; remember which, for the preview.
    const defaulted = new Set(["name", "altitude_m", "relieve_at_pct", "ends", "paused"].filter((k) => s[k] == null));
    const v = { kind, defaulted, name: s.name ?? W.KIND_NAME[kind] };
    if (typeof v.name !== "string" || !v.name.trim()) fail("spec.name: expected text");

    if (!isObj(s.where)) fail(`spec.where: expected one of ${WHERE_KEYS[kind].join(", ")}`);
    const wk = Object.keys(s.where);
    if (wk.length !== 1 || !WHERE_KEYS[kind].includes(wk[0])) fail(`spec.where: a ${kind} takes ${WHERE_KEYS[kind].join(" or ")}${wk.length ? `, not ${wk.join(", ")}` : ""}`);
    const w = s.where[wk[0]];
    if (wk[0] === "point") {
      const [x, y] = coord(w, "where.point");
      v.geom = { type: "point", x, y };
    } else if (wk[0] === "line") v.geom = { type: "line", pts: coords(w, "where.line", 2), closed: false };
    else if (wk[0] === "perimeter") v.geom = { type: "line", pts: coords(w, "where.perimeter", 3), closed: true };
    else if (wk[0] === "area") v.geom = { type: "area", pts: coords(w, "where.area", 3) };
    else {
      if (typeof w !== "string" || !W.trackable(w)) fail(`where.follow: nothing called "${w}" to follow (try convoy, a TAK contact, a detection or a drone)`);
      v.geom = { type: "object", ref: w };
    }
    v.whereKey = JSON.stringify(s.where);

    const ids = s.robots ?? [];
    if (!Array.isArray(ids)) fail("spec.robots: expected a list of robot ids, like [sim/mu-1, sim/cam-mast]");
    v.robots = [];
    for (const id of new Set(ids.map(String))) {
      const r = W.robot(id);
      if (!r) fail(`spec.robots: no robot "${id}" (there's ${W.robots.map((r) => r.id).join(", ")})`);
      if (kind === "survey" && !W.mobile(r)) fail(`spec.robots: ${id} is a fixed camera; a survey needs drones`);
      if (kind === "follow" && v.geom.ref === id) fail(`spec.robots: ${id} can't follow itself`);
      if (r.controller && r.controller !== S().me) fail(`spec.robots: ${id} is flown by ${r.controller}`);
      v.robots.push(r);
    }

    const num = (val, def, lo, hi, what) => {
      if (val == null) return def;
      if (typeof val !== "number" || val < lo || val > hi) fail(`spec.${what}: expected a number from ${lo} to ${hi}`);
      return val;
    };
    v.alt = num(s.altitude_m, DEFAULTS.alt[kind], 10, 120, "altitude_m");
    v.relieveAt = num(s.relieve_at_pct, DEFAULTS.relieveAt, 10, 80, "relieve_at_pct");
    v.keep = s.ends ?? DEFAULTS.keep[kind];
    if (!["until removed", "until done"].includes(v.keep)) fail(`spec.ends: "until removed" or "until done"`);
    v.paused = s.paused ?? false;
    if (typeof v.paused !== "boolean") fail("spec.paused: true or false");
    return v;
  }

  // Send a changed spec to the task server for a running task. Returns what changed.
  function apply(a, o) {
    if (isObj(o) && o.type && o.type !== W.typeOf(a.kind)) fail(`type: ${a.id} is a ${W.typeOf(a.kind)}; a running task can't change type. Paste it as a new task instead.`);
    const v = validate(o, { forId: a.id });
    const changed = [];
    if (v.name !== a.name) (changed.push("name"), (a.name = v.name));
    if (v.keep !== a.keep) (changed.push("ends"), (a.keep = v.keep));
    if (v.relieveAt !== a.relieveAt) (changed.push("relief"), (a.relieveAt = v.relieveAt));
    if (v.alt !== a.alt) (changed.push("altitude"), W.setAreaAlt(a, v.alt));
    const want = new Set(v.robots.map((r) => r.id));
    const before = [...a.robots].sort().join();
    const moved = [];
    for (const id of [...a.robots]) if (!want.has(id)) W.unassign(W.robot(id));
    for (const r of v.robots) {
      if (r.area === a.id) continue;
      if (r.area) moved.push(`${r.id} from ${r.area}`);
      if (S().possessed === r.id) GCS.app.exitRemote();
      W.assign(r, a);
    }
    if ([...a.robots].sort().join() !== before) changed.push("robots");
    if (v.whereKey !== JSON.stringify(where(a))) {
      changed.push("where");
      W.reshapeArea(a, v.geom);
    }
    if (v.paused !== (!!a.paused && !a.pausedByPackage) && !a.noRunner) {
      changed.push(v.paused ? "paused" : "resumed");
      v.paused ? W.pauseArea(a) : W.resumeArea(a);
    }
    GCS.emit("areas");
    return { changed, moved };
  }

  // ---- What Apply would do ----------------------------------------------------
  //
  // Not a text diff: a field left out goes back to its default, and some
  // edits reach further than the line that changed (a robot leaving another
  // task, a survey starting over). Each change is { field, from, to, note,
  // warn }.

  const whereText = (w) => {
    const [k, val] = Object.entries(w)[0];
    if (k === "point") return `point [${val.join(", ")}]`;
    if (k === "follow") return `follow ${W.trackableName(val)}`;
    return `${k}, ${val.length} points`;
  };

  function plan(a, v) {
    const out = [];
    const cur = spec(a);
    const dflt = (k) => (v.defaulted.has(k) ? "left out, so back to the default" : "");
    const add = (field, from, to, note = "", warn = false) => out.push({ field, from: String(from), to: String(to), note, warn });

    if (v.name !== cur.name) add("name", cur.name, v.name, dflt("name"));

    const nw = JSON.parse(v.whereKey);
    if (v.whereKey !== JSON.stringify(cur.where)) {
      const [ck, cv] = Object.entries(cur.where)[0];
      const [nk, nv] = Object.entries(nw)[0];
      let to = whereText(nw);
      if (ck === nk && nk === "point") to = `moved ${GCS.util.fmtDist(GCS.util.dist(XY(cv), XY(nv)))}`;
      else if (ck === nk && nk !== "follow" && cv.length === nv.length) {
        const most = Math.max(...cv.map((p, i) => GCS.util.dist(XY(p), XY(nv[i]))));
        to = `reshaped, points moved up to ${GCS.util.fmtDist(most)}`;
      }
      const station = a.robots.map(W.robot).find((r) => r.role === "station");
      const notes = [];
      if (a.kind === "survey" && a.progress > 0) notes.push(`survey starts over (was ${Math.round(a.progress * 100)}%)`);
      if (station) notes.push(`${station.id} flies to the new ${a.kind === "follow" ? "target" : "place"}`);
      add("where", whereText(cur.where), to, notes.join("; "), a.kind === "survey" && a.progress > 0);
    }

    const want = new Set(v.robots.map((r) => r.id));
    for (const id of a.robots) {
      if (want.has(id)) continue;
      const r = W.robot(id);
      add("robots", `− ${id}`, "", r.kind === "ptz" ? "goes back to scanning" : r.role === "station" ? "leaves station and holds where it is" : "holds where it is", r.role === "station");
    }
    for (const r of v.robots) {
      if (a.robots.includes(r.id)) continue;
      let note = r.kind === "ptz" ? "points at it when in range" : "joins the rotation";
      let warn = false;
      const other = r.area && W.area(r.area);
      if (other) {
        const left = other.robots.filter((id) => id !== r.id && W.robot(id).kind === "mu");
        note = `leaves ${other.id} ${other.name}${r.kind === "mu" && !left.length ? `, which is left with no drones` : ""}`;
        warn = r.kind === "mu" && !left.length;
      }
      if (S().possessed === r.id) (note += "; you stop remoting it"), (warn = true);
      add("robots", "", `+ ${r.id}`, note, warn);
    }

    if (v.alt !== cur.altitude_m) add("altitude_m", cur.altitude_m, v.alt, dflt("altitude_m") || "robots on it climb or descend where they are");
    if (v.relieveAt !== cur.relieve_at_pct) add("relieve_at_pct", cur.relieve_at_pct, v.relieveAt, dflt("relieve_at_pct"));
    if (v.keep !== cur.ends) add("ends", cur.ends, v.keep, dflt("ends") || (v.keep === "until done" && a.done ? "it's finished, so it removes itself" : ""), v.keep === "until done" && a.done);
    if (v.paused !== cur.paused)
      add("paused", cur.paused, v.paused, a.noRunner ? "no runner: it stays stopped until its package is back" : v.paused ? "its robots hold where they are" : "its robots pick up where they left off");
    return out;
  }

  // What Create would make, without making it.
  function planNew(objs) {
    const taken = new Set();
    return objs.map((o, i) => {
      let v;
      try {
        v = validate(o);
      } catch (e) {
        throw new Error(objs.length > 1 ? `Task ${i + 1}: ${e.message}` : e.message);
      }
      const left = [];
      const robots = v.robots.filter((r) => {
        const busy = r.area || taken.has(r.id);
        if (busy) left.push(`${r.id} (on ${r.area ?? "another task here"})`);
        return !busy;
      });
      robots.forEach((r) => taken.add(r.id));
      const to = `${W.typeOf(v.kind)} · ${v.name} · ${whereText(JSON.parse(v.whereKey))} · ${robots.length ? robots.map((r) => r.id).join(", ") : "no robots yet"}`;
      return { field: "new", from: "", to, note: left.length ? `left out ${left.join(", ")}` : "", warn: left.length > 0 };
    });
  }

  // Make new tasks from data (pasted or typed). Robots already on another
  // task are left out rather than taken from it: a copy brings the shape
  // and settings, not someone else's robots.
  function create(objs) {
    const vs = objs.map((o, i) => {
      try {
        return validate(o);
      } catch (e) {
        throw new Error(objs.length > 1 ? `Task ${i + 1}: ${e.message}` : e.message);
      }
    });
    const made = [];
    const left = [];
    const taken = new Set();
    for (const v of vs) {
      const robots = v.robots.filter((r) => {
        const busy = r.area || taken.has(r.id);
        if (busy) left.push(`${r.id} (on ${r.area ?? "another pasted task"})`);
        return !busy;
      });
      robots.forEach((r) => taken.add(r.id));
      const a = W.addArea({ kind: v.kind, geom: v.geom, robots, keep: v.keep, name: v.name });
      a.alt = v.alt;
      a.relieveAt = v.relieveAt;
      if (v.paused) W.pauseArea(a);
      made.push(a);
    }
    return { made, left };
  }

  // ---- Clipboard ------------------------------------------------------------

  const selectedTask = () => W.area(S().selectedArea);
  const typing = (e) => e.target.closest?.("input, textarea, [contenteditable]");

  function copyText(text, what) {
    navigator.clipboard.writeText(text).then(
      () => toast(`Copied ${what} as YAML`),
      () => toast("The browser wouldn't allow copying", "warn"),
    );
  }

  function pasteText(text) {
    let objs;
    try {
      objs = parse(text);
    } catch {
      return false;
    }
    if (!objs.some((o) => isObj(o) && typeof o.type === "string" && o.type.includes("/"))) return false;
    try {
      const { made, left } = create(objs);
      if (made.length === 1) GCS.app.selectArea(made[0].id, { fly: true });
      toast(`Pasted ${made.map((a) => a.id).join(", ")}${left.length ? ` · left out ${left.join(", ")}` : ""}`);
    } catch (e) {
      // Show it in the editor with the problem, to fix and create from there.
      open(null, { text, error: e.message });
    }
    return true;
  }

  window.addEventListener("copy", (e) => {
    if (typing(e) || !window.getSelection().isCollapsed) return;
    const a = selectedTask();
    if (!a) return;
    e.clipboardData.setData("text/plain", toYaml(a));
    e.preventDefault();
    toast(`Copied ${a.id} ${a.name} as YAML`);
  });
  window.addEventListener("paste", (e) => {
    if (typing(e)) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    if (pasteText(text)) e.preventDefault();
    else toast("The clipboard doesn't hold a task (YAML with type: and spec:)", "warn");
  });

  async function pasteFromClipboard() {
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      return open(null, { note: "The browser wouldn't share the clipboard: paste here (Ctrl+V), then Create." });
    }
    if (!pasteText(text)) open(null, { text, error: text.trim() ? "That isn't a task: expected YAML with type: and spec:" : "The clipboard is empty" });
  }

  // ---- Data view ------------------------------------------------------------

  const TEMPLATE = `# A new task. type is <package>/<task>: tactical/watch, tactical/patrol,
# tactical/follow, gis/survey. Coordinates are [lon, lat].
type: tactical/watch
spec:
  name: Point watch
  where:
    point: [${LL(0, 0).join(", ")}]
  robots: []
`;

  // { id: task id or null for a new one, dirty, base: spec when last shown }
  let view = null;
  const root = el("div", "dataview");
  root.id = "dataview";
  root.hidden = true;
  const head = el("div", "dv-head");
  const sub = el("div", "dv-sub");
  const note = el("div", "dv-note");
  // The editor: a plain textarea with transparent text over a highlighted
  // copy of the same text, scrolled together.
  const edit = el("div", "dv-edit");
  const hl = el("pre", "dv-hl");
  const ta = el("textarea", "dv-text");
  ta.spellcheck = false;
  ta.autocomplete = "off";
  edit.append(hl, ta);
  const err = el("div", "dv-err");
  // What Apply (or Create) would do, worked out as you type.
  const changes = el("div", "dv-changes");
  const bar = el("div", "dv-bar");
  const btn = (label, title, fn, cls = "") => {
    const b = el("button", cls, label);
    b.type = "button";
    b.title = title;
    b.onclick = fn;
    return b;
  };
  const bApply = btn("Apply", "Send the spec to the task server (Ctrl+Enter)", () => commit(), "primary");
  const bRevert = btn("Revert", "Throw away your edits and show it live again (Esc)", () => revert());
  const bCopy = btn("Copy", "Copy this YAML", () => copyText(ta.value, view?.id ?? "the draft"));
  const bClose = btn("×", "Close (Esc)", () => close(), "dv-x");
  // Start a new task from this one (with your edits, if any): its type and
  // spec, without the topic and status that belong to the running one.
  const bNew = btn("New from this", "Open a new task with this one's type and spec, to change and Create", () => newFromThis());
  bar.append(bApply, bRevert, bCopy, bNew);
  function newFromThis() {
    let o;
    try {
      o = parse(ta.value)[0];
    } catch (e) {
      return showError(e.message);
    }
    if (!isObj(o)) return showError("Nothing to start from");
    const doc = new YAML.Document({ type: o.type, spec: o.spec });
    doc.commentBefore = ` New task, from ${view.id}. Robots already on a task will be left out.`;
    open(null, { text: dump(doc) });
  }
  root.append(head, sub, note, edit, changes, err, bar);
  document.getElementById("stage").append(root);

  // ---- Highlighting -------------------------------------------------------
  //
  // Line by line, enough for task YAML: comments, keys, list dashes, flow
  // lists, and scalars by kind. The read-only status block is dimmed, and
  // the line an error is about is marked.

  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const tok = (cls, s) => (s ? `<span class="y-${cls}">${esc(s)}</span>` : "");
  function scalar(v) {
    const t = v.trim();
    const pad = v.slice(0, v.length - v.trimStart().length);
    let cls = "str";
    if (/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(t)) cls = "num";
    else if (/^(true|false)$/.test(t)) cls = "bool";
    else if (/^(null|~)$/.test(t)) cls = "null";
    else if (/^[A-Za-z]+-\d+$/.test(t) && W.robot(t)) cls = "robot";
    return esc(pad) + tok(cls, t) + esc(v.slice(pad.length + t.length));
  }
  // A value: a flow list ([a, b, [c, d]]) piece by piece, otherwise one scalar.
  function value(v) {
    if (!/^\s*\[/.test(v)) return /^\s*["']/.test(v) ? tok("str", v) : scalar(v);
    return v
      .split(/([[\],])/)
      .map((p) => (/^[[\],]$/.test(p) ? tok("punct", p) : p ? scalar(p) : ""))
      .join("");
  }
  // Split off a trailing " # comment" that isn't inside quotes.
  function splitComment(s) {
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) q = c === q ? null : q;
      else if (c === '"' || c === "'") q = c;
      else if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) return [s.slice(0, i), s.slice(i)];
    }
    return [s, ""];
  }
  function line(s) {
    const [body, comment] = splitComment(s);
    if (/^---\s*$/.test(body)) return tok("doc", body) + tok("comment", comment);
    const m = body.match(/^(\s*)((?:- )*)(?:([^\s#"'[\]{},][^:#]*?|"[^"]*"|'[^']*')(:)(?=\s|$))?(.*)$/);
    if (!m) return esc(body) + tok("comment", comment);
    const [, indent, dash, key, colon, rest] = m;
    const keyCls = key && !indent && !dash ? "key top" : "key";
    return esc(indent) + tok("punct", dash) + (key ? `<span class="y-${keyCls}">${esc(key)}</span>` + tok("punct", colon) : "") + value(rest) + tok("comment", comment);
  }
  // Lines edited since it was last shown live: a longest-common-subsequence
  // line diff. `added` are new or changed lines, `cut` the lines that
  // something was deleted just above.
  function lineDiff(before, after) {
    const A = before.split("\n");
    const B = after.split("\n");
    const n = A.length;
    const m = B.length;
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const added = new Set();
    const cut = new Set();
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) i++, j++;
      else if (L[i + 1][j] >= L[i][j + 1]) cut.add(j), i++;
      else added.add(j++);
    }
    while (j < m) added.add(j++);
    if (i < n) cut.add(m - 1);
    for (const k of added) cut.delete(k);
    return { added, cut };
  }

  let errLine = null;
  function highlight() {
    let ro = false;
    const d = view?.dirty && view.baseText != null ? lineDiff(view.baseText, ta.value) : null;
    const out = ta.value.split("\n").map((s, i) => {
      if (/^\S/.test(s) && !s.startsWith("#")) ro = /^status:/.test(s);
      const cls = [ro && "y-ro", d?.added.has(i) && "y-add", d?.cut.has(i) && "y-cut", errLine === i + 1 && "y-errline"].filter(Boolean).join(" ");
      const h = line(s) || " ";
      return cls ? `<span class="${cls}">${h}</span>` : h;
    });
    // A spare line, so the copy can always scroll as far as the textarea.
    hl.innerHTML = out.join("\n") + "\n ";
    syncScroll();
  }
  function syncScroll() {
    hl.scrollTop = ta.scrollTop;
    hl.scrollLeft = ta.scrollLeft;
  }
  ta.addEventListener("scroll", syncScroll);

  // Which line an error is about: the YAML line it names, or the first line
  // with the field it complains about ("spec.robots: …" → "robots:").
  function locate(msg) {
    const n = msg.match(/^YAML, line (\d+)/);
    if (n) return +n[1];
    const f = msg.match(/^(?:spec\.|where\.)?([a-z_]+)(?: point (\d+))?:/);
    if (!f) return null;
    const lines = ta.value.split("\n");
    const i = lines.findIndex((s) => new RegExp(`^\\s*${f[1]}:`).test(s));
    if (i < 0) return null;
    // "where.area point 3": the third item under it.
    if (f[2]) {
      let k = 0;
      for (let j = i + 1; j < lines.length; j++) if (/^\s*- /.test(lines[j]) && ++k === +f[2]) return j + 1;
    }
    return i + 1;
  }
  function showError(msg, { scroll = true } = {}) {
    err.textContent = msg ?? "";
    errLine = msg ? locate(msg) : null;
    highlight();
    if (errLine && scroll) {
      // Bring the line into view.
      const lh = parseFloat(getComputedStyle(ta).lineHeight) || 17;
      const y = (errLine - 1) * lh;
      if (y < ta.scrollTop || y > ta.scrollTop + ta.clientHeight - 2 * lh) ta.scrollTop = Math.max(0, y - ta.clientHeight / 3);
    }
  }

  function open(a, { text, error, note: n } = {}) {
    view = { id: a?.id ?? null, dirty: !a, base: null };
    root.hidden = false;
    errLine = null;
    if (a) render(a, true);
    else {
      ta.value = text ?? TEMPLATE;
      note.textContent = n ?? "New: write or paste a task (several, separated by ---), then Create.";
      note.className = "dv-note";
    }
    showError(error);
    refresh();
    ta.focus();
  }
  function close() {
    view = null;
    root.hidden = true;
    ta.blur();
  }
  const isOpen = () => !!view;

  function render(a, force) {
    const text = toYaml(a);
    view.base = JSON.stringify(spec(a));
    view.baseText = text;
    if (!force && text === ta.value) return;
    // Keep the caret and scroll where they were while it updates under you.
    const { selectionStart: s0, selectionEnd: s1, scrollTop } = ta;
    ta.value = text;
    highlight();
    if (document.activeElement === ta) ta.setSelectionRange(s0, s1);
    ta.scrollTop = scrollTop;
  }

  function revert() {
    if (!view) return;
    if (!view.id) return close();
    view.dirty = false;
    errLine = null;
    err.textContent = "";
    const a = W.area(view.id);
    if (a) render(a, true);
    refresh();
  }

  function commit() {
    if (!view) return;
    errLine = null;
    err.textContent = "";
    try {
      const objs = parse(ta.value);
      if (!view.id) {
        const { made, left } = create(objs);
        toast(`Task server: created ${made.map((a) => a.id).join(", ")}${left.length ? ` · left out ${left.join(", ")}` : ""}`);
        if (made.length === 1) {
          GCS.app.selectArea(made[0].id, { fly: true });
          open(made[0]);
        } else close();
        return;
      }
      const a = W.area(view.id);
      if (!a) fail(`${view.id} no longer exists; Copy your edits, or remove topic: and paste them as a new task`);
      if (objs.length > 1) fail("One task here; to make several, paste them on the map");
      const { changed, moved } = apply(a, objs[0]);
      view.dirty = false;
      render(a, true);
      toast(changed.length ? `Task server: ${a.id} ${changed.join(", ")}${moved.length ? ` (moved ${moved.join(", ")})` : ""}` : `${a.id}: no changes`);
    } catch (e) {
      showError(e.message);
    }
    refresh();
  }

  // Work out what Apply would do and show it; invalid YAML shows its error
  // (without jumping to it while you type) and Apply waits.
  let shown = "";
  function preview() {
    if (!view) return;
    let rows = [];
    let error = null;
    const a = view.id && W.area(view.id);
    if (view.dirty && (a || !view.id)) {
      try {
        const objs = parse(ta.value);
        if (!view.id) rows = planNew(objs);
        else {
          if (objs.length > 1) fail("One task here; to make several, paste them on the map");
          const o = objs[0];
          if (isObj(o) && o.type && o.type !== W.typeOf(a.kind)) fail(`type: ${a.id} is a ${W.typeOf(a.kind)}; a running task can't change type. Paste it as a new task instead.`);
          rows = plan(a, validate(o, { forId: a.id }));
        }
      } catch (e) {
        error = e.message;
      }
    }
    const n = rows.length;
    bApply.disabled = !!error || (view.dirty && !n) || (!!view.id && !a);
    bApply.textContent = view.id ? (n ? `Apply ${n} change${n > 1 ? "s" : ""}` : "Apply") : n ? `Create ${n} task${n > 1 ? "s" : ""}` : "Create";
    let html = "";
    if (view.dirty && !error) {
      const head = !n ? "No changes yet" : view.id ? `Apply will change, on tasks/${view.id}:` : "Create will make:";
      html = `<div class="dv-ch-head">${esc(head)}</div>`;
      for (const r of rows) {
        const val = r.from && r.to ? `<span class="from">${esc(r.from)}</span> → <span class="to">${esc(r.to)}</span>` : r.from ? `<span class="from">${esc(r.from)}</span>` : `<span class="to">${esc(r.to)}</span>`;
        html += `<div class="dv-ch ${r.warn ? "warn" : ""}"><span class="f">${esc(r.field)}</span><span class="v">${val}</span>${r.note ? `<span class="n">${esc(r.note)}</span>` : ""}</div>`;
      }
    }
    if (html !== shown) (changes.innerHTML = shown = html);
    if ((error ?? "") !== err.textContent) showError(error, { scroll: false });
  }

  function refresh() {
    if (!view) return;
    const s = S();
    // Not editing: follow the selected task, like an inspector.
    if (view.id && !view.dirty && s.selectedArea && s.selectedArea !== view.id) {
      view.id = s.selectedArea;
      showError(null);
    }
    const a = view.id && W.area(view.id);
    bRevert.textContent = view.id ? "Revert" : "Cancel";
    bRevert.disabled = !!view.id && !view.dirty;
    bNew.hidden = !view.id;
    // Only when it changes: rebuilding it each tick made its icon flicker.
    const title = view.id ? `${GCS.map.KIND_ICON[a?.kind] ?? ""} ${view.id} ${a?.name ?? ""}` : "New task from YAML";
    if (head.dataset.title !== title) {
      head.dataset.title = title;
      head.textContent = title;
      head.append(bClose);
    }
    sub.textContent = view.id ? `tasks/${view.id} · ${a ? W.typeOf(a.kind) : "?"} · owned by task-server` : "will be created on the task server";
    preview();
    if (!view.id) return;
    if (!a) {
      note.textContent = `${view.id} has been removed from the task server.`;
      note.className = "dv-note warn";
      return;
    }
    if (!view.dirty) {
      render(a);
      note.textContent = "Live · type to edit (live updates pause while you do)";
      note.className = "dv-note";
    } else if (JSON.stringify(spec(a)) !== view.base) {
      note.textContent = `${view.id} changed on the server since you started editing: Apply overwrites it, Revert shows the new one`;
      note.className = "dv-note warn";
    } else {
      note.textContent = "Editing · live updates paused · Ctrl+Enter applies, Esc reverts";
      note.className = "dv-note editing";
    }
  }
  setInterval(refresh, 250);
  GCS.on("areas", refresh);

  let previewTimer = 0;
  ta.addEventListener("input", () => {
    if (view && !view.dirty) (view.dirty = true), refresh();
    highlight();
    clearTimeout(previewTimer);
    previewTimer = setTimeout(preview, 120);
  });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      view?.dirty && view.id ? revert() : close();
    } else if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      ta.setRangeText("  ", ta.selectionStart, ta.selectionEnd, "end");
      ta.dispatchEvent(new Event("input"));
    }
  });

  GCS.taskdata = { toYaml, toYamlAll, parse, validate, apply, create, open, close, isOpen, copyText, pasteFromClipboard };
})();
