// The DOM around the map: top bar, robot roster, alert queue, hop bar (in
// remote), hint bar, toasts, the controls sheet, and the key/button glyphs
// everything else uses. The hint bar and controls sheet are generated from
// the command registry, so they can't drift from the real bindings.

(function () {
  const { el, fmtClock } = GCS.util;
  const W = GCS.world;
  const S = () => GCS.state;
  const $ = (id) => document.getElementById(id);

  // ---- Glyphs ------------------------------------------------------------

  const KEY_LABEL = {
    Ctrl: "Ctrl",
    Shift: "⇧",
    Alt: "Alt",
    Space: "Space",
    Escape: "Esc",
    Enter: "Enter",
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
  };
  const PAD_LABEL = { Up: "▲", Down: "▼", Left: "◀", Right: "▶", View: "⧉", Menu: "≡", LS: "L3", RS: "R3" };

  function keyGlyph(k) {
    const span = el("span", "glyph");
    k.split("+").forEach((part) => span.append(el("kbd", "", KEY_LABEL[part] ?? part)));
    return span;
  }
  function padGlyph(b) {
    const cls = ["A", "B", "X", "Y"].includes(b) ? `pad face pad-${b}` : ["Up", "Down", "Left", "Right"].includes(b) ? "pad dpad" : "pad shoulder";
    return el("span", cls, PAD_LABEL[b] ?? b);
  }
  // The first binding of a command for the current input, or null.
  function bindingGlyph(cmd, modality = S().modality, mode = S().mode) {
    const C = GCS.commands;
    if (modality === "pad") {
      const b = C.padFor(cmd, mode)[0];
      return b ? padGlyph(b) : null;
    }
    const k = C.keysFor(cmd, mode)[0];
    return k ? keyGlyph(k) : null;
  }
  // Free-form glyph for things that aren't commands (sticks, mouse).
  function rawGlyph(text, kind) {
    if (kind === "pad") return el("span", "pad shoulder", text);
    if (kind === "mouse") return el("span", "glyph mouse", text);
    return keyGlyph(text);
  }

  // ---- Toasts ------------------------------------------------------------

  function toast(text, level = "info") {
    const t = el("div", `toast ${level}`, text);
    $("toasts").append(t);
    // Up for as long as it takes to read while watching a map, which is a
    // good deal longer than it takes to read it alone, and longer the more
    // it matters. It has been 2.8 s for everything, then 2.5 s plus 60 ms a
    // character, and both were too short in use. Now: 5 s plus 90 ms a
    // character and never under 7 s; a warning at least 14 s; nothing past
    // 20 s by the clock. A critical one does not time out at all: it stays
    // until it is clicked. The clock stops while the pointer is over the
    // stack, and a click sends any of them away. The alert itself is in the
    // alerts list either way.
    const sticky = level === "crit";
    let left = Math.min(20000, Math.max(level === "warn" ? 14000 : 7000, 5000 + 90 * String(text).length));
    // No more than five at once: the oldest that is not critical gives way
    // (the oldest of all, if they all are).
    const up = [...$("toasts").children].filter((c) => !c.classList.contains("out"));
    for (let over = up.length - 5; over > 0; over--) {
      const old = up.find((c) => c.isConnected && !c.classList.contains("crit") && c !== t) ?? up.find((c) => c.isConnected && c !== t);
      old?.remove();
    }
    const go = () => {
      t.classList.add("out");
      setTimeout(() => t.remove(), 500);
    };
    t.title = sticky ? "Click to dismiss" : "Click to dismiss · stays while the pointer is here";
    t.style.cursor = "pointer";
    t.style.pointerEvents = "auto";
    t.onclick = go;
    if (sticky) return;
    let last = performance.now();
    const tick = setInterval(() => {
      const now = performance.now();
      if (!t.isConnected) return clearInterval(tick);
      if (!$("toasts").matches(":hover")) left -= now - last;
      last = now;
      if (left <= 0) (clearInterval(tick), go());
    }, 200);
  }

  // ---- Top bar -------------------------------------------------------------

  function topbar() {
    const s = S();
    const chip = $("mode-chip");
    if (s.mode === "remote") {
      const r = W.robot(s.possessed);
      chip.className = `mode-chip remote ${s.observing ? "observing" : ""}`;
      chip.innerHTML = "";
      chip.append(el("span", "dot"), el("b", "", s.observing ? "OBSERVING" : s.camOnly ? "CAMERA" : "REMOTE"), el("span", "", ` ${r.name}`));
      chip.style.setProperty("--c", r.color);
    } else {
      chip.className = "mode-chip";
      chip.textContent = "FLEET";
    }
    const ops = $("ops");
    ops.innerHTML = "";
    ops.append(el("span", "op me", `${s.me} (you)`), el("span", "op", "HAWK-2"), el("span", "op tak", "TAK · 3"));
    const n = W.alerts.filter((a) => !a.acked).length;
    const ac = $("alert-count");
    ac.textContent = n ? `${n} alert${n > 1 ? "s" : ""}` : "no alerts";
    ac.className = n ? (W.alerts.some((a) => !a.acked && a.level === "crit") ? "crit" : "warn") : "";
    $("clock").textContent = fmtClock(W.t);
    const mod = $("modality");
    mod.textContent = s.modality === "pad" ? "🎮 Controller" : "⌨ Keyboard & mouse";
    mod.title = "Hints follow the last device you used. Click to preview the other.";
    const th = $("theme");
    th.textContent = s.theme === "day" ? "☀ Day" : "☾ Dark";
    th.title = "Day: light and high-contrast for sunlight. Dark: for low light. (Shift+D)";
  }

  // ---- Roster ----------------------------------------------------------------

  const cards = new Map();
  const earlier = new Map(); // robot id -> the problem it had, and when it cleared
  let areasKey = "";
  // ---- Filtering the Robots and Tasks lists ----------------------------------
  //
  // Every word typed must appear somewhere in what's known about the item.
  // A task knows its robots and a robot knows its tasks, so "mu-3" in Tasks
  // finds the tasks sim/mu-3 is on, and "TK-1" in Robots finds TK-1's robots.
  // A word ending in a number doesn't run on into more digits: TK-1 isn't TK-12.
  const wordRe = (w) => new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + (/\d$/.test(w) ? "(?!\\d)" : ""), "i");
  function matches(query, hay) {
    const text = hay.filter(Boolean).join(" ");
    return query.trim().split(/\s+/).filter(Boolean).every((w) => wordRe(w).test(text));
  }
  const taskHay = (a) => [a.id, a.name, a.kind, W.typeOf(a.kind), a.status, a.keep, a.paused && "paused", !a.covered && "uncovered", ...a.robots];
  // The extra camera an aircraft carries, as a small tag on its card. Most
  // have only the daylight one and get nothing, so the two kinds that do
  // stand out when you are choosing who to send. Words, not just a glyph:
  // nobody should have to learn what a half-moon means.
  const SENSORS = [
    ["thermal", "◐", "THERMAL", "Carries a thermal camera beside the daylight one: finds people under trees"],
    ["ndvi", "❋", "NDVI", "Carries a plant-health (NDVI) camera beside the daylight one"],
  ];
  // A small coloured dot with the sensor's glyph, the word on hover. They
  // were tags with the name spelled out, which made a point of a feature
  // the next demo is not about.
  const sensorBadge = (r) =>
    SENSORS.filter(([k]) => r[k])
      .map(([k, glyph, word, tip]) => `<span class="sensor ${k}" title="${word}: ${tip}"><i>${glyph}</i></span>`)
      .join("");
  const robotHay = (r) => [r.id, r.kind === "ptz" ? "camera ptz" : "drone mu", r.thermal && "thermal ir infrared", r.ndvi && "ndvi plant health multispectral", r.mode, r.task, r.role, r.controller, ...W.areas.filter((a) => a.robots.includes(r.id)).map((a) => a.id)];

  // What the map keeps lit while the open list is filtered; the rest is dimmed.
  // Filtering tasks keeps their robots lit; filtering robots keeps their tasks.
  // Null when nothing is filtered (or the list isn't open).
  function mapFocus() {
    const s = S();
    if (!s.showRoster || s.mode !== "overview") return null;
    const tab = s.rosterTab;
    const q = (tab === "robots" || tab === "areas") && s.filter[tab].trim();
    if (!q) return null;
    const robots = new Set();
    const areas = new Set();
    if (tab === "areas") {
      for (const a of W.areas) if (matches(q, taskHay(a))) (areas.add(a.id), a.robots.forEach((id) => robots.add(id)));
    } else {
      for (const r of W.robots) if (matches(q, robotHay(r))) robots.add(r.id);
      for (const a of W.areas) if (a.robots.some((id) => robots.has(id))) areas.add(a.id);
    }
    return { robots, areas };
  }

  // The box itself: built once, so typing isn't interrupted by redraws.
  function filterBox(which, placeholder) {
    const box = el("div", "list-filter");
    const input = el("input");
    input.type = "text";
    input.placeholder = placeholder;
    input.autocomplete = "off";
    input.spellcheck = false;
    const clear = el("button", "list-filter-x", "×");
    clear.type = "button";
    clear.title = "Clear the filter";
    const set = (v) => {
      S().filter[which] = v;
      input.value = v;
      clear.hidden = !v;
      update();
    };
    input.oninput = () => set(input.value);
    clear.onclick = () => set("");
    // Esc clears it, then a second Esc leaves the box for the map's keys.
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (input.value) set("");
      else input.blur();
    });
    clear.hidden = true;
    box.append(input, clear);
    // Set from elsewhere (a command): show it, unless it's being typed in.
    box.sync = () => {
      const v = S().filter[which];
      if (document.activeElement !== input && input.value !== v) input.value = v;
      clear.hidden = !v;
    };
    return box;
  }

  let areasFilter = null;
  // Tasks folded down to their name. With six or seven running, the cards
  // (status line, a chip per robot, the assign button) fill the panel and
  // the one you care about is somewhere off the bottom. Folding the others
  // leaves a list of names, each still showing whether it is covered.
  const folded = new Set();
  function areaSection(root) {
    const s = S();
    const sec = root.querySelector(".areas");
    if (!areasFilter) {
      areasFilter = filterBox("areas", "Filter tasks: TK-2, mu-3, patrol…");
      sec.append(el("div", "areas-new"), areasFilter, el("div", "areas-list"));
    }
    areasFilter.sync();
    const q = s.filter.areas;
    const key = W.areas.map((a) => `${a.id}|${a.status}|${a.covered}|${a.robots.join()}|${a.keep}|${a.name}|${a.paused}|${s.selectedArea === a.id}|${folded.has(a.id)}`).join("/") + `#${s.group.size}#${s.modality}#${Object.values(W.packages).map((p) => p.installed).join()}#${q}`;
    if (key === areasKey) return;
    areasKey = key;
    const top = sec.querySelector(".areas-new");
    top.innerHTML = "";
    const C = GCS.commands;
    // New task: draw it, then pick its robots (or use the group, if there is one).
    const head = el("div", "panel-title");
    head.append(el("span", "", s.group.size ? `New task with group of ${s.group.size}` : "New task"));
    top.append(head);
    const news = el("div", "new-tasks");
    for (const [id, word] of [["area.watch", "Watch"], ["area.patrol", "Patrol"], ["area.survey", "Survey"], ["area.follow", "Follow"], ["area.fromYaml", "From YAML"], ["zone.add", "Keep-out"]]) {
      const cmd = C.get(id);
      // (A keep-out area is not a task, but this is where you go to draw on
      // the map, and it had no button anywhere: only Shift+K and the palette.)
      const b = el("button", "new-task");
      b.type = "button";
      b.title = typeof cmd.desc === "function" ? cmd.desc({}) : cmd.desc;
      b.append(el("span", "kind", cmd.icon), el("span", "", word));
      const g = bindingGlyph(cmd, undefined, "overview");
      if (g) b.append(g);
      b.onclick = () => C.execute(cmd);
      // A kind whose package isn't on the task server: greyed, saying why.
      const avail = cmd.available?.(s) ?? true;
      if (avail !== true) (b.classList.add("unavailable"), (b.title = avail));
      news.append(b);
    }
    top.append(news);
    const list = sec.querySelector(".areas-list");
    list.innerHTML = "";
    const shown = q.trim() ? W.areas.filter((a) => matches(q, taskHay(a))) : W.areas;
    const running = el("div", "panel-title");
    running.append(el("span", "", shown.length < W.areas.length ? `Running · ${shown.length} of ${W.areas.length}` : `Running · ${W.areas.length}`));
    if (shown.length > 1) {
      // One click for the lot, either way.
      const allFolded = shown.every((a) => folded.has(a.id));
      const all = el("button", "fold-all", allFolded ? "Show details" : "Names only");
      all.type = "button";
      all.title = allFolded ? "Open every task card" : "Fold every task card down to its name";
      all.onclick = () => {
        for (const a of shown) allFolded ? folded.delete(a.id) : folded.add(a.id);
        areasKey = null;
        areaSection(root);
      };
      running.append(all);
    }
    list.append(running);
    if (!W.areas.length) list.append(el("div", "empty-note", "None. Start one above: draw it on the map, then pick its robots."));
    else if (!shown.length) list.append(el("div", "empty-note", `No task matches "${q.trim()}".`));
    for (const a of shown) {
      const isFolded = folded.has(a.id);
      const c = el("div", `op-card ${s.selectedArea === a.id ? "selected" : ""} ${a.covered ? "" : "uncovered"} ${a.paused ? "paused" : ""} ${isFolded ? "folded" : ""}`);
      const top = el("div", "row1");
      const fold = el("button", "fold", isFolded ? "▸" : "▾");
      fold.type = "button";
      fold.title = isFolded ? `Show ${a.id}'s details` : `Fold ${a.id} down to its name`;
      fold.onpointerdown = (e) => e.stopPropagation();
      fold.onclick = () => {
        isFolded ? folded.delete(a.id) : folded.add(a.id);
        areasKey = null;
        areaSection(root);
      };
      top.append(fold, el("span", "kind", GCS.map.KIND_ICON[a.kind]), el("b", "", a.id), el("span", "name", a.name));
      // Folded, the one thing it must still say is that nobody is on it.
      if (isFolded) top.append(el("span", "keep", a.covered ? `${a.robots.length} on it` : "NOT COVERED"));
      else top.append(el("span", "keep", a.keep));
      // Its data view: the task as the YAML object the task server holds.
      const yb = el("button", "card-data", "{}");
      yb.type = "button";
      yb.title = `${W.typeOf(a.kind)} · data view as YAML (Y)`;
      yb.onpointerdown = (e) => e.stopPropagation();
      yb.onclick = () => C.execute(C.get("area.data"), { op: a });
      if (!isFolded) top.append(yb);
      c.append(top);
      if (!isFolded) c.append(el("div", "status", a.status));
      const chips = el("div", "chips");
      for (const id of a.robots) {
        const r = W.robot(id);
        const ch = el("span", `role ${r.role?.replace(/ /g, "-") ?? ""}`, `${r.name} ${r.role ?? ""}`);
        ch.style.setProperty("--c", r.color);
        ch.onpointerdown = (e) => {
          e.stopPropagation();
          GCS.app.select(r.id, { fly: true });
        };
        const x = el("span", "chip-x", "×");
        x.title = `Take ${r.name} off ${a.id}`;
        x.onpointerdown = (e) => {
          e.stopPropagation();
          C.execute(C.get("area.unassign"), { robot: r });
        };
        ch.append(x);
        chips.append(ch);
      }
      const add = el("button", `chip-add ${a.robots.some((id) => W.robot(id).kind === "mu") ? "" : "urgent"}`, a.robots.length ? "+ Assign robots" : "+ Assign robots · none yet");
      add.type = "button";
      add.title = "Choose robots for this task (or drag a robot card here)";
      add.onpointerdown = (e) => e.stopPropagation();
      add.onclick = () => C.execute(C.get("area.add"), { op: a });
      chips.append(add);
      if (!isFolded) c.append(chips);
      // Drop a robot card here to assign it.
      c.ondragover = (e) => {
        if (!e.dataTransfer.types.includes("text/x-robot")) return;
        e.preventDefault();
        c.classList.add("drop");
      };
      c.ondragleave = () => c.classList.remove("drop");
      c.ondrop = (e) => {
        e.preventDefault();
        c.classList.remove("drop");
        const r = W.robot(e.dataTransfer.getData("text/x-robot"));
        if (r) C.execute(C.get("area.add"), { op: a, robots: [r] });
      };
      c.onpointerdown = () => GCS.app.selectArea(a.id, { fly: true });
      c.oncontextmenu = (e) => {
        e.preventDefault();
        GCS.app.selectArea(a.id);
        GCS.palette.open({ scope: { op: a } });
      };
      list.append(c);
    }
  }

  // Markers we've published and detections, with what you can do to them.
  let pointsKey = "";
  function pointsSection(root) {
    const s = S();
    const sec = root.querySelector(".points");
    const marks = [...W.detections, ...W.markers];
    const key = marks.map((m) => `${m.id}|${m.label}|${m.published}|${Math.round(W.t - (m.t ?? 0)) > 20}`).join("/") + `#${s.selectedMark}#${s.modality}`;
    if (key === pointsKey) return;
    pointsKey = key;
    sec.innerHTML = "";
    const head = el("div", "panel-title");
    head.append(el("span", "", "Markers & detections"));
    const g = bindingGlyph(GCS.commands.get("selection.delete"), undefined, "overview");
    const h = el("span", "hint-inline");
    h.append(el("span", "muted", "right-click · "), ...(g ? [g, el("span", "", " delete")] : []));
    head.append(h);
    sec.append(head);
    if (!marks.length) sec.append(el("div", "empty-note", "None yet. Drop a marker from the palette (right-click the map), or X while remoting."));
    for (const m of marks) {
      const det = W.isDetection(m);
      const stale = det && W.t - m.t > 20;
      const c = el("div", `op-card mark-card ${det ? "det" : "marker"} ${s.selectedMark === m.id ? "selected" : ""} ${stale ? "stale" : ""}`);
      const top = el("div", "row1");
      top.append(el("span", "kind", det ? "◆" : "▼"), el("b", "", det ? `${m.kind} ${m.id}` : m.label), el("span", "keep", det ? (m.published ? "published" : "unconfirmed") : "on TAK"));
      c.append(top, el("div", "status", det ? `seen by ${m.by} · ${Math.round(W.t - m.t)}s ago` : `dropped by ${m.by}`));
      if (m.snap) {
        const img = el("img", "snap");
        img.src = m.snap;
        img.alt = "Detection snapshot";
        c.append(img);
      }
      c.onpointerdown = () => GCS.app.selectMark(m.id, { fly: true });
      c.oncontextmenu = (e) => {
        e.preventDefault();
        GCS.app.selectMark(m.id);
        GCS.palette.open({ scope: { mark: m, point: { x: m.x, y: m.y } } });
      };
      sec.append(c);
    }
  }

  // History: commands run from the palette, newest first, each with when,
  // what it said back, and a way to run it again.
  let historyKey = "";
  function historySection(root) {
    const s = S();
    const sec = root.querySelector(".history");
    const key = `${s.history.length}|${s.history[0]?.n}|${Math.floor(W.t / 5)}`;
    if (key === historyKey) return;
    historyKey = key;
    sec.innerHTML = "";
    const head = el("div", "panel-title");
    head.append(el("span", "", "Command history"));
    sec.append(head);
    if (!s.history.length) sec.append(el("div", "empty-note", "Nothing yet. Commands you run from the palette (Ctrl+K) show here."));
    for (const h of s.history) sec.append(commandCard(h, { again: true }));
  }

  // A command that was run, as a card: its icon, title, when, who ran it and
  // what it said. History shows these; so does the assistant's chat.
  function commandCard(h, { again = false } = {}) {
    const c = el("div", "op-card history-card");
    const top = el("div", "row1");
    top.append(el("span", "kind", h.cmd.icon ?? "›"), el("span", "", h.title), el("span", "keep", GCS.util.fmtClock(h.t)));
    c.append(top);
    const said = [h.via === "assistant" ? "by the assistant" : null, h.out].filter(Boolean).join(" · ");
    if (said) c.append(el("div", "status", said));
    if (again) {
      const b = el("button", "chip-add", "Run again");
      b.type = "button";
      b.title = "Run this command again, with the same choices";
      b.onclick = () => GCS.commands.execute(h.cmd, h.args, { via: "palette" });
      c.append(b);
    }
    return c;
  }

  // One tab for robots, one for tasks. The tab follows the selection
  // (selecting a robot shows Robots, selecting a task shows Tasks).
  let tabsKey = "";
  function tabs(root) {
    const s = S();
    const bare = W.areas.filter((a) => !a.covered).length;
    const key = `${s.rosterTab}|${W.areas.length}|${bare}|${s.modality}|${W.markers.length}|${W.detections.length}|${s.history.length}`;
    if (key === tabsKey) return;
    tabsKey = key;
    const bar = root.querySelector(".roster-tabs");
    bar.innerHTML = "";
    const list = [
      ["robots", "Robots", W.robots.length],
      ["areas", "Tasks", W.areas.length],
      ["points", "Points", W.markers.length + W.detections.length],
      ["history", "History", s.history.length],
      ["assistant", "AI", null],
    ];
    for (const [id, label, n] of list) {
      const t = el("button", `roster-tab ${s.rosterTab === id ? "on" : ""}`);
      t.append(el("span", "", label));
      if (n != null) t.append(el("span", `count ${id === "areas" && bare ? "bad" : ""}`, String(n)));
      t.onclick = () => GCS.app.rosterTab(id);
      // Dragging a robot card over a tab opens it (to drop it on a task).
      t.ondragenter = () => S().rosterTab !== id && GCS.app.rosterTab(id);
      bar.append(t);
    }
    const g = bindingGlyph(GCS.commands.get("view.rosterTab"));
    if (g) {
      g.classList?.add("tab-key");
      bar.append(g);
    }
  }

  function roster() {
    const s = S();
    const root = $("roster");
    root.hidden = !(s.showRoster && s.mode === "overview");
    if (root.hidden) return;
    if (!cards.size) {
      root.append(el("div", "roster-tabs"), el("div", "areas"), el("div", "robots"), el("div", "points"), el("div", "history"), el("div", "assistant"));
      const list = root.querySelector(".robots");
      const head = el("div", "panel-title robots-title");
      list.append(head, filterBox("robots", "Filter robots: mu-3, TK-1, camera…"));
      W.robots.forEach((r, i) => {
        const c = el("div", `card ${r.kind}`);
        c.style.setProperty("--c", r.color);
        c.innerHTML = `
          <canvas class="thumb"></canvas>
          <span class="sensors">${sensorBadge(r)}</span>
          <div class="info">
            <div class="row1"><span class="num">${r.num}</span><b class="name">${r.name}</b><span class="mode"></span></div>
            <div class="task"></div>
            <div class="row3"><span class="bat"><i></i></span><span class="batn"></span><span class="link"></span><span class="ctl"></span></div>
          </div>
          <span class="tick"></span>`;
        c.onclick = (e) => (e.shiftKey ? GCS.app.toggleGroup(r) : GCS.app.select(r.id, { fly: true }));
        if (r.kind === "mu" || r.kind === "ptz") {
          c.draggable = true;
          c.ondragstart = (e) => {
            e.dataTransfer.setData("text/x-robot", r.id);
            e.dataTransfer.effectAllowed = "move";
          };
        }
        c.ondblclick = () => GCS.commands.run("robot.remote", { robot: r });
        c.oncontextmenu = (e) => {
          e.preventDefault();
          GCS.app.select(r.id);
          GCS.palette.open({ scope: { robot: r } });
        };
        list.append(c);
        cards.set(r.id, c);
      });
    }
    tabs(root);
    root.querySelector(".areas").hidden = s.rosterTab !== "areas";
    root.querySelector(".robots").hidden = s.rosterTab !== "robots";
    root.querySelector(".points").hidden = s.rosterTab !== "points";
    root.querySelector(".history").hidden = s.rosterTab !== "history";
    root.querySelector(".assistant").hidden = s.rosterTab !== "assistant";
    if (s.rosterTab === "areas") return areaSection(root);
    if (s.rosterTab === "points") return pointsSection(root);
    if (s.rosterTab === "history") return historySection(root);
    if (s.rosterTab === "assistant") return GCS.assistant.render(root.querySelector(".assistant"));
    const rt = root.querySelector(".robots-title");
    const rq = s.filter.robots;
    root.querySelector(".robots .list-filter").sync();
    const hit = (r) => !rq.trim() || matches(rq, robotHay(r));
    const nShown = W.robots.filter(hit).length;
    rt.innerHTML = "";
    rt.append(el("span", "", (s.group.size ? `Robots · group of ${s.group.size}` : "Robots") + (nShown < W.robots.length ? ` · ${nShown} of ${W.robots.length}` : "")));
    rt.append(el("span", "hint-inline muted", "⇧click to group"));
    let none = root.querySelector(".robots .empty-note");
    if (!none) root.querySelector(".robots .list-filter").after((none = el("div", "empty-note")));
    none.hidden = nShown > 0;
    none.textContent = `No robot matches "${rq.trim()}".`;
    for (const [i, r] of W.robots.entries()) {
      const c = cards.get(r.id);
      c.hidden = !hit(r);
      if (c.hidden) continue;
      const full = GCS.map.statusFull(r);
      const st = full.level;
      // The dot says how bad; hovering the name says what. Two different
      // problems wearing the same dot is only workable if the card can tell
      // you which one it is without reading the whole row.
      // A problem that has fixed itself leaves a quiet mark: a hollow ring
      // where the dot was, saying what it was and how long ago. It goes
      // when you select the robot, or after five minutes. A link that
      // drops and comes back while you were looking elsewhere is worth
      // knowing about, and not worth the same dot as one that is down now.
      const was = earlier.get(r.id);
      if (st !== "ok") earlier.set(r.id, { why: full.why, live: true, t: W.t });
      else if (was?.live) earlier.set(r.id, { why: was.why, live: false, t: W.t });
      const past = earlier.get(r.id);
      if (past && !past.live && (s.selected === r.id || W.t - past.t > 300)) earlier.delete(r.id);
      const shown = st === "ok" ? earlier.get(r.id) : null;
      c.classList.toggle("earlier", !!shown);
      c.querySelector(".name").title = full.why || (shown ? `Earlier: ${shown.why} · cleared ${Math.round(W.t - shown.t)} s ago` : r.name);
      c.classList.toggle("selected", s.selected === r.id);
      c.classList.toggle("grouped", s.group.has(r.id));
      c.dataset.status = st;
      const landed = r.kind === "mu" && r.alt < 0.2;
      c.classList.toggle("landed", landed);
      // One that lands drops to the bottom with the other spares rather than
      // leaving a grey card among the ones that are working. The badge is the
      // robot's own number now, so moving a card doesn't renumber anything.
      c.style.order = (landed ? 1000 : 0) + i;
      const mode = c.querySelector(".mode");
      mode.textContent = r.mode;
      mode.style.color = GCS.map.MODE_COLOR[r.mode] ?? "#ccc";
      const oc = GCS.map.outlineOf(r);
      c.style.setProperty("--m", oc ?? "transparent");
      c.style.setProperty("--mw", oc ? "2.5px" : "0px");
      c.style.setProperty("--c", r.color);
      c.style.setProperty("--ink", GCS.util.inkOn(r.color));
      c.querySelector(".task").textContent = r.task;
      const bat = c.querySelector(".bat i");
      if (r.kind === "ptz") {
        c.querySelector(".bat").hidden = true;
        c.querySelector(".batn").textContent = `MAINS · ${r.zoom.toFixed(1)}×`;
        c.querySelector(".link").textContent = "WIRED";
      } else {
        bat.style.width = `${r.battery}%`;
        bat.style.background = r.battery < 15 ? "var(--crit)" : r.battery < 25 ? "var(--warn)" : "var(--ok)";
        const charging = r.alt < 0.2 && r.battery < 100 && Math.hypot(r.x - W.home.x, r.y - W.home.y) < 40;
        c.querySelector(".batn").textContent = `${Math.round(r.battery)}%${charging ? " ⚡" : ""}`;
        const bars = Math.ceil(r.link / 25);
        const hops = r.mesh?.hops.length;
        c.querySelector(".link").textContent = r.mesh ? "▂▄▆█".slice(0, bars).padEnd(4, "·") + (hops > 1 ? ` ${hops}h` : "") + (r.relaying ? ` ⇄${r.relaying}` : "") : "NO LINK";
        c.querySelector(".link").title = r.mesh ? `${r.mesh.mbps.toFixed(1)} Mb/s over ${hops} hop${hops > 1 ? "s" : ""} to ${r.mesh.gateway}${r.relaying ? ` · relaying for ${r.relaying}` : ""}` : "No mesh route";
        c.querySelector(".link").style.color = r.link < 45 ? "var(--warn)" : "var(--muted)";
      }
      const ctl = c.querySelector(".ctl");
      ctl.textContent = r.controller ? (r.controller === s.me ? "YOU" : r.controller) : "";
      ctl.className = `ctl ${r.controller ? "on" : ""}`;
      const tc = c.querySelector("canvas.thumb");
      if (r.thumb) {
        if (tc.width !== r.thumb.width) {
          tc.width = r.thumb.width;
          tc.height = r.thumb.height;
        }
        const ctx = tc.getContext("2d");
        ctx.drawImage(r.thumb, 0, 0);
        if (r.kind === "mu" && r.alt < 0.5) {
          ctx.fillStyle = "rgba(0,0,0,0.55)";
          ctx.fillRect(0, 0, tc.width, tc.height);
        }
      }
    }
  }

  // ---- Alerts ----------------------------------------------------------------

  function alerts() {
    const root = $("alerts");
    const s = S();
    const unacked = W.alerts.filter((a) => !a.acked);
    const recent = W.alerts.filter((a) => a.acked).slice(0, 3);
    root.hidden = !W.alerts.length;
    root.innerHTML = "";
    const head = el("div", "panel-title");
    head.append(el("span", "", `Alerts · ${unacked.length}`));
    // Which thresholds are deciding what reaches this list (W.ALERT_PROFILES).
    const prof = W.ALERT_PROFILES.find((p) => p.id === W.alertProfile);
    if (prof) {
      const tag = el("span", "hint-inline", prof.name);
      tag.title = `${prof.desc}\nBattery ${W.alertRules.batWarn}/${W.alertRules.batCrit}%, link under ${W.alertRules.linkWarn}, no route held ${W.alertRules.noRouteHold}s. Change it in the palette.`;
      head.append(tag);
    }
    const next = GCS.commands.get("alert.next");
    const g = bindingGlyph(next);
    if (g && unacked.length) {
      const h = el("span", "hint-inline");
      h.append(g, el("span", "", " next"));
      head.append(h);
    }
    root.append(head);
    for (const a of [...unacked, ...recent].slice(0, 8)) {
      const row = el("div", `alert ${a.level} ${a.acked ? "acked" : ""} ${s.alertFocus === a.id ? "focus" : ""}`);
      const r = a.robot && W.robot(a.robot);
      const who = el("span", "who", r ? r.name : a.area ?? "GCS");
      if (a.area) who.style.color = "#7cf0c0";
      if (r) who.style.color = r.color;
      const age = a.repeats ? `×${a.repeats} · ${Math.round(W.t - a.t)}s` : `${Math.round(W.t - a.t)}s`;
      row.append(who, el("span", "what", a.text), el("span", "age", age));
      if (a.snap) {
        const img = el("img", "snap");
        img.src = a.snap;
        img.alt = "Detection snapshot";
        row.classList.add("has-snap");
        row.append(img);
      }
      row.onpointerdown = (e) => e.button === 0 && GCS.app.jumpToAlert(a);
      // Right-click: what it's about, with its actions, as on the map. The
      // alert stays focused, so "Acknowledge" in the palette acts on it.
      row.oncontextmenu = (e) => {
        e.preventDefault();
        GCS.app.jumpToAlert(a);
        const mark = a.det && W.mark(a.det);
        const op = a.area && W.area(a.area);
        const r = a.robot && W.robot(a.robot);
        if (mark) {
          GCS.app.selectMark(mark.id);
          GCS.palette.open({ scope: { mark, point: { x: mark.x, y: mark.y } } });
        } else if (op) GCS.palette.open({ scope: { op } });
        else if (r) GCS.palette.open({ scope: { robot: r } });
        else if (a.where) GCS.palette.open({ scope: { point: { x: a.where.x, y: a.where.y } } });
        else GCS.palette.open();
      };
      root.append(row);
    }
  }

  // ---- Hop bar (remote) ----------------------------------------------------

  function hopbar() {
    const s = S();
    const root = $("hopbar");
    root.hidden = s.mode !== "remote";
    if (root.hidden) return;
    // It is rebuilt on every update, so where it was scrolled to has to be
    // carried over, or a strip too long for the window snaps back to the
    // start each time.
    const at = root.scrollLeft;
    root.innerHTML = "";
    const prev = GCS.commands.get("remote.hopPrev");
    const next = GCS.commands.get("remote.hopNext");
    const gp = bindingGlyph(prev);
    if (gp) root.append(gp);
    for (const r of W.robots) {
      const st = GCS.map.statusOf(r);
      const chip = el("button", `hop ${r.id === s.possessed ? "current" : ""} ${st}`);
      chip.style.setProperty("--c", r.color);
      // Without the "sim/" every name here starts with: it is the same for
      // all of them, and dropping it is most of what lets eleven fit.
      chip.title = r.name;
      // Somebody else flying it goes on the same line as the battery. On a
      // line of its own it made that one chip a third taller than the rest.
      const line = el("span", "", r.kind === "ptz" ? "PTZ" : `${Math.round(r.battery)}%`);
      if (r.controller && r.controller !== s.me) line.append(" ", el("span", "ctl", r.controller));
      chip.append(el("b", "", r.name.replace(/^[^/]+\//, "")), line);
      chip.onpointerdown = () => r.id !== s.possessed && GCS.app.hop(r);
      root.append(chip);
    }
    const gn = bindingGlyph(next);
    if (gn) root.append(gn);
    root.scrollLeft = at;
    // The one you are on is always in view, even when the strip scrolls.
    const cur = root.querySelector(".hop.current");
    if (cur && (cur.offsetLeft < root.scrollLeft || cur.offsetLeft + cur.offsetWidth > root.scrollLeft + root.clientWidth)) {
      root.scrollLeft = cur.offsetLeft - (root.clientWidth - cur.offsetWidth) / 2;
    }
  }

  // ---- Hint bar ----------------------------------------------------------------

  // Continuous controls aren't commands: they're axes, read every frame.
  const AXES = {
    overview: {
      kbm: [
        ["WASD", "pan"],
        ["Q E", "rotate"],
        ["R F", "tilt"],
        ["Wheel", "zoom", "mouse"],
        // The fourth entry: only on the controls sheet (?), not the hint
        // bar. Clicking to select needs no telling, and right-click repeats
        // the "Actions…" hint beside it; the bar has no room for either.
        ["Click", "select", "mouse", true],
        ["Right-click", "actions", "mouse", true],
      ],
      pad: [
        ["LS", "pan"],
        ["RS", "zoom · rotate"],
        ["LT RT", "tilt"],
      ],
    },
    remote: {
      kbm: [
        ["WASD", "move"],
        ["Q E", "yaw"],
        ["R F", "climb"],
        ["↑ ↓ / drag", "camera"],
        ["Right-click", "actions", "mouse", true],
      ],
      pad: [
        ["LS", "climb · yaw"],
        ["RS", "move"],
        ["LT RT", "camera"],
      ],
    },
    // Remote into a PTZ camera: the same sticks pan, tilt and zoom.
    ptz: {
      kbm: [
        ["A D / Q E", "pan"],
        ["W S", "tilt"],
        ["R F", "zoom"],
        ["Drag · right-drag", "look", "mouse"],
      ],
      pad: [
        ["LS", "zoom · pan"],
        ["RS", "tilt · pan"],
      ],
    },
  };
  const axesFor = (s) => (s.mode === "remote" && (s.camOnly || W.robot(s.possessed)?.kind === "ptz") ? AXES.ptz : AXES[s.mode]);

  let lastHints = "";
  window.addEventListener("resize", () => hints());
  function hints() {
    const s = S();
    const root = $("hints");
    const mod = s.modality;
    const C = GCS.commands;
    const items = [];
    if (s.pick?.kind === "steer") {
      items.push([rawGlyph("Click or drag", "mouse"), "they went this way"]);
      items.push([keyGlyph("Backspace"), "all round again"]);
      items.push([rawGlyph("Space+Drag", "mouse"), "move the map"]);
      items.push([keyGlyph("Enter"), "done"]);
    } else if (s.pick?.kind === "paint") {
      const pad = mod === "pad";
      if (pad) items.push([padGlyph("A"), "paint here"]);
      else {
        items.push([rawGlyph("Drag", "mouse"), s.pick.erase ? "rub out" : "paint"]);
        items.push([rawGlyph("Drag the edge", "mouse"), "bigger or smaller"]);
        items.push([rawGlyph("Drag the dot", "mouse"), "move the circle"]);
        items.push([keyGlyph("E"), s.pick.erase ? "back to painting" : "eraser"]);
        items.push([keyGlyph("1+2+3"), `brush: ${GCS.app.BRUSH_NAMES[s.pick.brush]}`]);
        items.push([rawGlyph("Space+Drag", "mouse"), "move the map"]);
      }
      items.push([pad ? padGlyph("X") : keyGlyph("Backspace"), "undo"]);
      items.push([pad ? padGlyph("Y") : keyGlyph("Enter"), "search this"]);
      items.push([pad ? padGlyph("B") : keyGlyph("Escape"), "cancel"]);
    } else if (s.pick?.kind === "blocks") {
      const pad = mod === "pad";
      items.push([pad ? padGlyph("A") : rawGlyph("Click", "mouse"), "add or remove a block"]);
      items.push([pad ? padGlyph("Y") : keyGlyph("Enter"), "search these"]);
      items.push([pad ? padGlyph("B") : keyGlyph("Escape"), "cancel"]);
    } else if (s.pick && s.pick.kind !== "point") {
      const pad = mod === "pad";
      items.push(pad ? [rawGlyph("LS", "pad"), "aim"] : [rawGlyph("Click", "mouse"), "add a point"]);
      if (pad) items.push([padGlyph("A"), "add a point"]);
      items.push([pad ? padGlyph("X") : keyGlyph("Backspace"), "undo point"]);
      items.push([pad ? padGlyph("Y") : keyGlyph("Enter"), `finish ${s.pick.kind === "line" ? "line" : "area"}`]);
      if (!pad && !s.pick.circle) items.push([rawGlyph("Alt+Click", "mouse"), "last point, and finish"]);
      if (!pad && s.pick.kind === "polygon") items.push([keyGlyph("C"), s.pick.circle ? "corners instead" : "circle instead"]);
      if (s.pick.kind === "line" && s.pick.pts.length >= 3) items.push([rawGlyph("Click", pad ? "pad" : "mouse"), "the first point: close it into a perimeter"]);
      items.push([pad ? padGlyph("B") : keyGlyph("Escape"), "cancel"]);
    } else if (s.pick) {
      items.push(mod === "pad" ? [rawGlyph("LS", "pad"), "aim"] : [rawGlyph("Click", "mouse"), "choose point"]);
      items.push([mod === "pad" ? padGlyph("A") : keyGlyph("Enter"), "confirm"]);
      items.push([mod === "pad" ? padGlyph("B") : keyGlyph("Escape"), "cancel"]);
    } else {
      if (!(s.mode === "remote" && s.observing)) {
        for (const [g, t, kind, sheetOnly] of axesFor(s)[mod]) if (!sheetOnly) items.push([rawGlyph(g, mod === "pad" ? "pad" : kind), t]);
      } else {
        items.push([el("span", "locked", "Controls locked"), `${W.robot(s.possessed).controller} is flying`]);
      }
      if (s.mode === "overview" && W.area(s.selectedArea)?.geom.pts && mod === "kbm") {
        items.push([rawGlyph("Drag", "mouse"), "a vertex · midpoint adds one"]);
        items.push([rawGlyph("Right-click", "mouse"), "a vertex deletes it"]);
      }
      const cmds = C.list
        .filter((c) => c.hint?.[s.mode] != null && C.exists(c))
        .sort((a, b) => a.hint[s.mode] - b.hint[s.mode]);
      for (const c of cmds) {
        const g = bindingGlyph(c);
        if (!g) continue;
        let args = {};
        if (c.needs?.includes("robot")) {
          const r = C.defaultRobot(c);
          if (!r) continue;
          args = { robot: r };
        }
        if (c.needs?.includes("op")) {
          // On a task: only with one selected.
          const a = W.area(s.selectedArea);
          if (!a) continue;
          args.op = a;
        } else if (c.needs?.includes("robots")) {
          // New tasks: shown with the group, if there is one.
          if (!s.group.size) continue;
          args.robots = C.defaultRobots(c, args) ?? [];
        }
        if (c.needs?.includes("mark")) {
          const m = W.mark(s.selectedMark);
          if (!m || (c.markFilter && !c.markFilter(m))) continue;
          args.mark = m;
        }
        if (c.check && c.check(s, args) !== true && c.id !== "alert.next") continue;
        if (c.id === "alert.next" && !W.alerts.some((a) => !a.acked)) continue;
        const t = C.hintTitle(c, args);
        // null: not worth its place on the bar right now.
        if (t != null) items.push([g, t]);
      }
    }
    // The bar's width is part of the key, so a resized window fits again.
    // What's visible of the bar: the page has a minimum width, so in a
    // narrow window the bar runs on past the window's edge.
    const left = root.getBoundingClientRect().left;
    const avail = Math.min(root.clientWidth, window.innerWidth - left) - 14;
    const key = items.map(([g, t]) => g.outerHTML + t).join("|") + "|" + avail;
    if (key === lastHints) return;
    lastHints = key;
    root.innerHTML = "";
    for (const [g, t] of items) {
      const h = el("span", "hint");
      h.append(g, el("span", "", t));
      root.append(h);
    }
    // Too many for the window: the bar used to cut them off mid-word. The
    // list is in order of importance, so drop from the end and say how many
    // went, with the key that shows them all.
    let more = null;
    let dropped = 0;
    const over = () => root.lastElementChild.getBoundingClientRect().right - left > avail;
    while (over() && root.children.length > (more ? 2 : 1)) {
      if (!more) {
        more = el("span", "hint more");
        more.append(keyGlyph("?"), el("span", "", ""));
        root.append(more);
      }
      more.previousElementSibling.remove();
      more.lastChild.textContent = `${++dropped} more`;
    }
  }

  // ---- Pick prompt ---------------------------------------------------------

  function pickPrompt() {
    const s = S();
    const p = $("pick-prompt");
    p.hidden = !s.pick;
    if (!s.pick) return;
    const pad = s.modality === "pad";
    if (s.pick.kind === "steer") {
      delete p.dataset.sig;
      const a = W.area(s.pick.area);
      p.textContent = `${a?.id ?? "The search"} is on its way · click or drag toward where they went, or Enter to leave it searching all round`;
      return;
    }
    p.classList.toggle("paint", s.pick.kind === "paint");
    if (s.pick.kind === "paint") {
      // Text, then the three brushes to click. Rebuilt only when it would
      // read differently, so a button is not replaced under the pointer.
      const sig = `${s.pick.prompt}|${s.pick.brush}|${s.pick.erase}|${pad}`;
      if (p.dataset.sig === sig) return;
      p.dataset.sig = sig;
      p.textContent = `${s.pick.prompt}: ${pad ? "A paints where the reticle is · " : ""}`;
      for (const [rub, label] of [[false, "Paint"], [true, "Erase"]]) {
        const b = el("button", `tool${s.pick.erase === rub ? " on" : ""}`, label);
        b.type = "button";
        b.title = rub ? "Eraser: drag to take ground out (E)" : "Brush: drag to paint ground in (E)";
        b.addEventListener("click", () => GCS.app.toggleErase(rub));
        p.append(b);
      }
      p.append(" · size ");
      GCS.app.BRUSHES.forEach((m, i) => {
        const b = el("button", `brush${i === s.pick.brush ? " on" : ""}`, "");
        b.type = "button";
        b.title = `${GCS.app.BRUSH_NAMES[i]} brush, ${m} m (${i + 1})`;
        b.style.setProperty("--d", `${8 + i * 6}px`);
        b.addEventListener("click", () => GCS.app.setBrush(i));
        p.append(b);
      });
      p.append(` · ${pad ? "Y" : "Enter"} to go on`);
      return;
    }
    delete p.dataset.sig;
    if (s.pick.kind === "point") p.textContent = `${s.pick.prompt}: ${pad ? "aim the reticle and press A" : "click a point on the map"}`;
    else if (s.pick.kind === "blocks") {
      const on = s.pick.blocks.filter((b) => b.on);
      p.textContent = `${s.pick.prompt}: ${on.length ? on.map((b) => b.name).join(" + ") : "nothing selected"} · click a block to add or remove it, ${pad ? "Y" : "Enter"} to go on`;
    } else if (s.pick.circle) p.textContent = `${s.pick.prompt}: ${s.pick.pts.length ? "click how far out it goes" : "click the middle of the circle"}`;
    else {
      const n = s.pick.pts.length;
      const need = s.pick.kind === "line" ? 2 : 3;
      p.textContent = `${s.pick.prompt}: ${pad ? "A adds a point" : "click to add points"} · ${n} so far${n >= need ? `, ${pad ? "Y" : "Enter"} to finish` : ` (at least ${need})`}`;
    }
  }

  // ---- Controls sheet ------------------------------------------------------

  function showHelp() {
    const root = $("help");
    root.innerHTML = "";
    const box = el("div", "help-box");
    box.append(el("h2", "", "Controls"));
    box.append(
      el(
        "p",
        "muted",
        "Generated from the command registry. Every discrete action is a command: it has a key, maybe a button, and is always in the palette. Continuous controls (sticks, WASD) are axes.",
      ),
    );
    const cols = el("div", "help-cols");
    for (const mode of ["overview", "remote"]) {
      const sec = el("section");
      sec.append(el("h3", "", mode === "overview" ? "Fleet view" : "Remote (one robot: a drone, or a PTZ camera)"));
      const tbl = el("table");
      const hdr = el("tr");
      hdr.append(el("th", "", ""), el("th", "", "Keyboard & mouse"), el("th", "", "Controller"));
      tbl.append(hdr);
      const AX = AXES[mode];
      for (let i = 0; i < Math.max(AX.kbm.length, AX.pad.length); i++) {
        const tr = el("tr", "axis");
        const k = AX.kbm[i];
        const p = AX.pad[i];
        tr.append(el("td", "", (k ?? p)[1]));
        const tk = el("td");
        if (k) tk.append(rawGlyph(k[0], k[2]));
        const tp = el("td");
        if (p) tp.append(rawGlyph(p[0], "pad"));
        tr.append(tk, tp);
        tbl.append(tr);
      }
      for (const c of GCS.commands.list) {
        if (!c.modes.includes(mode)) continue;
        const ks = GCS.commands.keysFor(c, mode);
        const ps = GCS.commands.padFor(c, mode);
        if (!ks.length && !ps.length) continue;
        if (c.quiet) continue;
        const tr = el("tr");
        tr.append(el("td", "", GCS.commands.title(c, {}).replace(/ robot…$/, " …")));
        const tk = el("td");
        ks.forEach((k) => tk.append(keyGlyph(k)));
        const tp = el("td");
        ps.forEach((b) => tp.append(padGlyph(b)));
        tr.append(tk, tp);
        tbl.append(tr);
      }
      sec.append(tbl);
      cols.append(sec);
    }
    box.append(cols);
    box.append(el("p", "muted", "1–6 select robots by number. Esc or ? closes this."));
    root.append(box);
    root.hidden = false;
    root.onclick = (e) => e.target === root && hideHelp();
  }
  function hideHelp() {
    $("help").hidden = true;
  }

  // Who you are flying, and whether you really have it.
  function banner() {
    const s = S();
    const root = $("remote-banner");
    root.hidden = s.mode !== "remote";
    if (root.hidden) return;
    const r = W.robot(s.possessed);
    root.style.setProperty("--c", r.color);
    root.innerHTML = "";
    root.append(el("div", "name", r.name), el("div", "task", r.task));
    const ctl = el(
      "div",
      `ctl ${s.observing ? "observing" : s.camOnly ? "camera" : "you"}`,
      s.observing
        ? `OBSERVING · ${r.controller} HAS CONTROL`
        : s.camOnly
          ? `${r.kind === "ptz" ? "CAMERA" : "CAMERA ONLY · AUTOPILOT FLYING"} · ${r.camHeld ? "YOU'RE AIMING" : "AIMING ITSELF"}`
          : "YOU HAVE CONTROL",
    );
    root.append(ctl);
    if (s.camOnly && r.camHeld) {
      const g = bindingGlyph(GCS.commands.get("remote.cameraAuto"));
      if (g) {
        const h = el("div", "hint-inline");
        h.append(g, el("span", "", " hand the camera back"));
        root.append(h);
      }
    }
    if (s.camOnly && r.kind === "mu") {
      const g = bindingGlyph(GCS.commands.get("remote.takeControls"));
      if (g) {
        const h = el("div", "hint-inline");
        h.append(g, el("span", "", " take the flight controls"));
        root.append(h);
      }
    }
    if (s.observing) {
      const g = bindingGlyph(GCS.commands.get("robot.requestControl"));
      if (g) {
        const h = el("div", "hint-inline");
        h.append(g, el("span", "", ` ask ${r.controller} for it`));
        root.append(h);
      }
    }
  }

  // ---- Layers panel ----------------------------------------------------------
  // A view onto the layer.* and base.* commands.

  let layersKey = "";
  // A click anywhere outside the Layers box closes it (the button that
  // opens it, on the map or in the rail, toggles it as before).
  document.addEventListener(
    "pointerdown",
    (e) => {
      const s = S();
      if (!s.layersOpen || e.target.closest?.("#layers, #ob-rail, #palette")) return;
      s.layersOpen = false;
    },
    true,
  );
  function layersPanel() {
    const s = S();
    const root = $("layers");
    root.hidden = s.mode !== "overview";
    const key = `${s.layersOpen}|${JSON.stringify(s.layers)}|${s.base}|${s.modality}`;
    if (key === layersKey) return;
    layersKey = key;
    root.innerHTML = "";
    const C = GCS.commands;
    const btn = el("button", `layers-btn ${s.layersOpen ? "on" : ""}`);
    btn.type = "button";
    // A map control, under zoom and compass, like the others.
    btn.append(el("span", "", "◧"));
    btn.title = "Layers (Alt+L)";
    btn.onclick = () => C.run("view.layers");
    root.append(btn);
    if (!s.layersOpen) return;
    const box = el("div", "layers-box");
    const top = el("div", "panel-title");
    top.append(el("span", "", "Base map"));
    const g = bindingGlyph(C.get("view.layers"));
    if (g) {
      const h = el("span", "hint-inline");
      h.append(g);
      top.append(h);
    }
    box.append(top);
    for (const b of GCS.map.BASES) {
      const row = el("label", "layer-row");
      const inp = el("input");
      inp.type = "radio";
      inp.name = "base";
      inp.checked = s.base === b.id;
      inp.onchange = () => C.run(`base.${b.id}`);
      row.append(inp, el("span", "lname", b.label));
      if (b.desc) row.title = b.desc;
      box.append(row);
    }
    box.append(el("div", "panel-title", "Layers"));
    let group = null;
    for (const ly of GCS.map.LAYERS) {
      if (ly.group !== group) {
        group = ly.group;
        box.append(el("div", "layer-group", GCS.map.LAYER_GROUPS.find((g) => g.id === group)?.label ?? ""));
      }
      const row = el("label", "layer-row");
      const inp = el("input");
      inp.type = "checkbox";
      inp.checked = !!s.layers[ly.id];
      inp.onchange = () => C.run(`layer.${ly.id}`);
      row.append(inp, el("span", "lname", ly.label));
      const k = bindingGlyph(C.get(`layer.${ly.id}`));
      if (k) row.append(k);
      if (ly.desc) row.title = ly.desc;
      box.append(row);
    }
    box.append(el("div", "empty-note", "Also in the palette: Map tab, or type a layer's name."));
    root.append(box);
  }

  function update() {
    layersPanel();
    banner();
    topbar();
    roster();
    alerts();
    hopbar();
    hints();
    pickPrompt();
    document.body.dataset.mode = S().mode;
    document.body.dataset.modality = S().modality;
  }

  // ---- Asking the operator ---------------------------------------------
  //
  // A detector that is unsure should say so to a person rather than pick a
  // side and act on it. This is the panel it asks through: a picture of
  // what it has, what it thinks, and the choices. It never closes itself.
  function askConfirm({ title, sub, img, caption, ref, actions = [] }) {
    const root = $("confirm");
    root.hidden = false;
    root.innerHTML = "";
    root.append(el("div", "cf-title", title));
    if (sub) root.append(el("div", "cf-sub", sub));
    if (img && ref) {
      // Two pictures to compare: what the camera has, and who you were
      // told to look for.
      const pair = el("div", "cf-pair");
      for (const [src, label] of [
        [img, "The camera"],
        [ref.img, ref.label ?? "The report"],
      ]) {
        const f = el("figure");
        const i = el("img");
        i.src = src;
        i.alt = label;
        f.append(i, el("figcaption", "", label));
        pair.append(f);
      }
      root.append(pair);
    } else if (img) {
      const i = el("img");
      i.src = img;
      i.alt = caption ?? "What the camera has";
      root.append(i);
      if (caption) root.append(el("div", "cf-caption", caption));
    }
    const row = el("div", "cf-row");
    for (const a of actions) {
      const b = el("button", a.kind ?? "");
      b.type = "button";
      b.textContent = a.label;
      b.onclick = () => {
        closeConfirm();
        a.run?.();
      };
      row.append(b);
    }
    root.append(row);
  }
  function closeConfirm() {
    const root = $("confirm");
    root.hidden = true;
    root.innerHTML = "";
  }
  const confirmOpen = () => !$("confirm").hidden;

  GCS.ui = {
    askConfirm,
    closeConfirm,
    confirmOpen,
    update,
    hints,
    toast,
    showHelp,
    hideHelp,
    helpOpen: () => !$("help").hidden,
    keyGlyph,
    padGlyph,
    bindingGlyph,
    commandCard,
    mapFocus,
  };
})();
