// The command palette: the one place every action can be found, and the way
// in for anything without a binding. It works the same from a keyboard
// (type to filter) and a controller (no typing: tabs, scopes, recents and the
// d-pad).
//
// Scopes narrow it to one thing: a robot ("mu-3 ›"), a task
// ("TK-1 ›") or a point on the map. A scoped palette shows only commands that
// act on that thing. It also asks for missing arguments (which robot? which
// robots? which task?) and for confirmation.

(function () {
  const { el } = GCS.util;
  const W = GCS.world;
  // Commands run from here are marked as from the palette, for History.
  const C = () => ({ ...GCS.commands, execute: (cmd, args, opts = {}) => GCS.commands.execute(cmd, args, { via: "palette", ...opts }) });
  const S = () => GCS.state;

  const TABS = [
    { id: "all", label: "All", groups: null },
    { id: "robot", label: "Robot", groups: ["Robot", "Remote"] },
    { id: "area", label: "Tasks", groups: ["Tasks"] },
    { id: "fleet", label: "Fleet", groups: ["Fleet"] },
    { id: "points", label: "Points", groups: ["Points"] },
    { id: "map", label: "Map", groups: ["Map", "Layers"] },
    { id: "alerts", label: "Alerts", groups: ["Alerts"] },
  ];
  const GROUP_ORDER = ["Robot", "Remote", "Tasks", "Points", "Alerts", "Fleet", "Map", "Layers", "General", "Dev"];

  const st = {
    open: false,
    scope: {},
    ask: null, // { what: "robot" | "robots" | "op", cmd, args, chosen? }
    confirming: null, // { cmd, args, go }
    query: "",
    tab: 0,
    sel: 0,
    items: [],
  };

  const root = document.getElementById("palette");
  root.innerHTML = `
    <div class="pal">
      <div class="pal-head"><div class="pal-scope"></div><input type="text" spellcheck="false" autocomplete="off" /></div>
      <div class="pal-tabs"></div>
      <div class="pal-list"></div>
      <div class="pal-foot"></div>
    </div>`;
  const input = root.querySelector("input");
  const scopeEl = root.querySelector(".pal-scope");
  const tabsEl = root.querySelector(".pal-tabs");
  const listEl = root.querySelector(".pal-list");
  const footEl = root.querySelector(".pal-foot");
  root.addEventListener("pointerdown", (e) => e.target === root && close());
  input.addEventListener("input", () => {
    st.query = input.value;
    st.sel = 0;
    render();
  });

  // ---- Items -------------------------------------------------------------

  const matches = (hay, words) => words.every((w) => hay.includes(w));
  const complete = (cmd, args) =>
    !(cmd.needs ?? []).some((n) => ["robot", "robots", "op"].includes(n) && !args[n]);

  function cmdItem(cmd, args) {
    const s = S();
    const avail = cmd.available?.(s) ?? true;
    const ok = avail !== true ? avail : complete(cmd, args) ? cmd.check?.(s, args) ?? true : true;
    const desc = typeof cmd.desc === "function" ? cmd.desc(args) : cmd.desc;
    return {
      type: "cmd",
      cmd,
      args,
      title: C().title(cmd, args),
      desc,
      disabled: ok === true ? null : ok,
      icon: cmd.icon,
      run: () => {
        close();
        C().execute(cmd, args);
      },
    };
  }

  function robotDesc(r) {
    if (r.kind === "ptz") return `PTZ camera · ${r.mode} · ${r.task}`;
    return `${r.role ? r.role : r.mode} · ${Math.round(r.battery)}%${r.thermal ? " · thermal camera" : ""} · ${r.task}`;
  }

  function robotItem(r, run) {
    return { type: "robot", robot: r, title: r.name, desc: robotDesc(r), icon: r.kind === "ptz" ? "▣" : "●", color: r.color, run };
  }

  function markTitle(m) {
    return W.isDetection(m) ? `${m.kind} ${m.id}` : m.label;
  }
  function markDesc(m) {
    return W.isDetection(m)
      ? `Detection · seen by ${m.by} · ${Math.round(W.t - m.t)}s ago${m.published ? " · published" : ""}`
      : `Marker · by ${m.by} · on TAK`;
  }
  function markItem(m, run) {
    const det = W.isDetection(m);
    return { type: "mark", mark: m, title: `${markTitle(m)} ›`, desc: markDesc(m), icon: det ? "◆" : "▼", color: det ? "#ffd84a" : "#ff7ad9", run };
  }

  function opItem(a, run) {
    return { type: "op", op: a, title: `${a.id} · ${a.name} ›`, desc: a.status, icon: GCS.map.KIND_ICON[a.kind], color: "#7cf0c0", run };
  }

  function build() {
    const s = S();
    const q = st.query.trim().toLowerCase();
    const words = q ? q.split(/\s+/) : [];
    const items = [];

    if (st.confirming) {
      const { cmd, args, go } = st.confirming;
      items.push({ type: "header", title: cmd.confirm });
      items.push({ type: "action", title: `Yes: ${C().title(cmd, args)}`, icon: "✓", danger: true, run: () => (close(), go()) });
      items.push({ type: "action", title: "Cancel", icon: "×", run: close });
      return items;
    }

    if (st.ask) {
      const { what, cmd, args } = st.ask;
      const name = C().title(cmd, {}).replace(/…$/, "");
      if (what === "op") {
        items.push({ type: "header", title: `${name}: which task?` });
        for (const a of W.areas) {
          if (words.length && !matches(`${a.id} ${a.name}`.toLowerCase(), words)) continue;
          items.push(opItem(a, () => (close(), C().execute(cmd, { ...args, op: a }))));
        }
        if (items.length === 1) items.push({ type: "empty", title: "There are no tasks." });
        return items;
      }
      if (what === "mark") {
        items.push({ type: "header", title: `${name}: which one?` });
        for (const m of [...W.markers, ...W.detections]) {
          if (cmd.markFilter && !cmd.markFilter(m)) continue;
          const t = markTitle(m);
          if (words.length && !matches(t.toLowerCase(), words)) continue;
          items.push(markItem(m, () => (close(), C().execute(cmd, { ...args, mark: m }))));
        }
        if (items.length === 1) items.push({ type: "empty", title: "There aren't any." });
        return items;
      }
      if (what === "target") {
        items.push({ type: "header", title: "Follow what?" });
        const skip = new Set((args.robots ?? []).map((r) => r.id));
        let kind = null;
        for (const t of W.trackables()) {
          if (skip.has(t.ref)) continue;
          if (words.length && !matches(`${t.name} ${t.kind}`.toLowerCase(), words)) continue;
          if (t.kind !== kind) items.push({ type: "header", title: (kind = t.kind) + "s" });
          const r = t.kind === "Robot" ? t.obj : null;
          items.push({
            type: "action",
            title: t.name,
            desc: r ? robotDesc(r) : t.kind === "Detection" ? `seen by ${t.obj.by} · ${Math.round(W.t - t.obj.t)}s ago` : t.kind,
            icon: { Vehicle: "▭", "TAK contact": "◆", Detection: "?", Robot: "●" }[t.kind],
            color: r ? r.color : t.kind === "TAK contact" ? "#3ee0e0" : t.kind === "Detection" ? "#ffd84a" : "#6aa8ff",
            run: () => (close(), C().execute(cmd, { ...args, target: t })),
          });
        }
        items.push({
          type: "action",
          title: "Pick it on the map…",
          icon: "⌖",
          run: () => {
            close();
            GCS.app.pick(`${name}: click what to follow`, (p) => {
              const t = W.trackableNear(p.x, p.y);
              if (!t) return GCS.app.toast("Nothing that moves there", "warn");
              C().execute(cmd, { ...args, target: t });
            }, { kind: "point", from: args.robots?.[0] });
          },
        });
        return items;
      }
      if (what === "robots") {
        const n = st.ask.chosen.size;
        st.ask.hold = st.ask.hold ?? 1;
        items.push({
          type: "action",
          title: n ? `Continue with ${n} robot${n > 1 ? "s" : ""}` : cmd.allowNone ? "Create it with no robots yet" : "Choose robots below",
          desc: !n && cmd.allowNone ? "Staff it later: Add robots to the task" : undefined,
          icon: "✓",
          primary: true,
          disabled: n || cmd.allowNone ? null : "Tick at least one",
          run: () => {
            const robots = [...st.ask.chosen].map(W.robot);
            const hold = Math.min(st.ask.hold, robots.length);
            close();
            const looking = [...(st.ask.looking ?? [])];
            const w = st.ask.wanted;
            const wanted = w ? { top: [...w.top], bottom: [...w.bottom], pack: w.extras.has("pack"), hat: w.extras.has("hat") } : null;
            C().execute(cmd, { ...args, robots, crew: { find: robots.length, hold: looking.length ? hold : robots.length }, searching: looking, wanted });
          },
        });
        // How many stay once the task has done what it was for. The rest go
        // back to the jobs they were taken off, which is the whole reason a
        // search can borrow the fleet without someone having to put it back
        // together afterwards.
        // Only where "found" means something: a search. On a watch or a
        // mapping survey nothing ever fires it, and a line that promises
        // what never happens is worse than no line.
        if (n > 1 && cmd.canSearch && st.ask.looking?.size) {
          const hold = Math.min(st.ask.hold, n);
          items.push({
            type: "action",
            icon: "⇄",
            title: `Once found, keep ${hold === 0 ? "none" : hold} · release ${n - hold}`,
            desc: "Click to change. The released ones return to what they were doing",
            run: () => {
              st.ask.hold = (st.ask.hold + 1) % (n + 1);
              render();
            },
          });
        }
        // A survey that is looking for somebody asks about what it finds; a
        // survey that is mapping stays quiet. The difference is the job, not
        // the shape, so it is asked here rather than guessed.
        if (cmd.canSearch) {
          // Tick boxes, one per kind of thing it could be looking for. This
          // was a single line you clicked to step through nobody, anyone,
          // a child, an adult: four clicks to find out what the choices
          // were, and no way to say "a child or a dog". Ticking none is the
          // mapping survey; ticking all is "anything alive".
          const look = (st.ask.looking = st.ask.looking ?? new Set());
          items.push({ type: "header", title: look.size ? "Looking for" : "Looking for · nothing ticked, so it only maps" });
          const KINDS = [
            ["child", "A child", "Adults it can clearly identify are passed over and counted"],
            ["adult", "An adult", "Children it can clearly identify are passed over and counted"],
            ["animal", "An animal", "A dog or other animal. Left unticked, the ones it is sure of are passed over"],
          ];
          for (const [k, title, desc] of KINDS) {
            items.push({
              type: "action",
              title,
              desc,
              check: look.has(k),
              run: () => {
                look.has(k) ? look.delete(k) : look.add(k);
                render();
              },
            });
          }
          // Then how to tell that person from the others, for a search for
          // a person: the attributes a detector's second stage reports.
          // Each row is a line of chips, since eighteen more tick rows
          // would push the robots off the screen. Nothing lit on a row
          // means any.
          if (look.has("child") || look.has("adult")) {
            const w = (st.ask.wanted = st.ask.wanted ?? { top: new Set(), bottom: new Set(), extras: new Set() });
            const colours = (set) =>
              Object.entries(W.COLOURS).map(([name, swatch]) => ({
                label: name,
                swatch,
                on: set.has(name),
                run: () => (set.has(name) ? set.delete(name) : set.add(name)),
              }));
            items.push({ type: "chips", title: "Top", any: "any colour", chips: colours(w.top) });
            items.push({ type: "chips", title: "Bottoms", any: "any colour", chips: colours(w.bottom) });
            items.push({
              type: "chips",
              title: "With",
              any: "not asked",
              chips: [
                ["pack", "a backpack"],
                ["hat", "a hat"],
              ].map(([k, label]) => ({ label, on: w.extras.has(k), run: () => (w.extras.has(k) ? w.extras.delete(k) : w.extras.add(k)) })),
            });
          }
        }
        items.push({ type: "header", title: `${name}: which robots?` });
      } else items.push({ type: "header", title: `${name}: which robot?` });
      // Nearest first once we know where they'd be going: picking the drone
      // that can be there soonest is the usual answer, and it saves reading
      // the whole list to work out which one that is.
      const to = args.target?.obj ?? (args.point && { x: args.point.x, y: args.point.y }) ?? null;
      const choices = to
        ? [...W.robots].sort((a, b) => Math.hypot(a.x - to.x, a.y - to.y) - Math.hypot(b.x - to.x, b.y - to.y))
        : W.robots;

      // Who the task would pick for itself. The same score the dispatcher
      // uses when it puts somebody on station: battery, already flying, and
      // how far it has to come. Offering it saves scrolling a fleet list
      // looking for whoever happens to be idle, which is the operator doing
      // by eye what the thing already knows.
      const usable = choices.filter(
        (r) => (!cmd.robotFilter || cmd.robotFilter(r, s, args)) && (!r.controller || r.controller === s.me) && r.mode !== "RTL" && r.battery > 25,
      );
      // Aircraft before mast cameras, whatever the numbers say. A camera is
      // on mains and never lands, so it wins on battery and on being up
      // already, and it cannot go anywhere: offering two of them as the
      // staffing for a task is not what anyone means by suggested.
      // For a search, an aircraft with a thermal camera is worth fetching
      // off the pad: it is the one that finds people under trees.
      const score = (r) => r.battery - (r.alt > 0.2 ? 0 : 30) - (to ? Math.hypot(r.x - to.x, r.y - to.y) / 20 : 0) + (cmd.canSearch && r.thermal ? 35 : 0);
      const suggested = [...usable]
        .sort((a, b) => (a.kind === "ptz") - (b.kind === "ptz") || score(b) - score(a))
        .slice(0, what === "robots" ? 2 : 1);
      const why = (r) =>
        [
          r.kind === "ptz" ? "on mains" : `${Math.round(r.battery)}%`,
          r.kind === "ptz" ? "fixed mast" : r.alt > 0.2 ? "flying" : "on the pad",
          r.thermal ? "thermal camera" : null,
          to ? `${Math.round(Math.hypot(r.x - to.x, r.y - to.y))} m away` : null,
        ]
          .filter(Boolean)
          .join(" · ");
      if (suggested.length && !words.length) {
        if (what === "robots") {
          const already = suggested.every((r) => st.ask.chosen.has(r.id));
          if (!already)
            items.push({
              type: "action",
              title: `Suggested: ${suggested.map((r) => r.name).join(" and ")}`,
              desc: suggested.length > 1 ? `${why(suggested[0])}, with ${suggested[1].name} to relieve it` : why(suggested[0]),
              icon: "★",
              run: () => {
                for (const r of suggested) st.ask.chosen.add(r.id);
                render();
              },
            });
        } else {
          const r = suggested[0];
          const a = { ...args, robot: r };
          const ok = cmd.check?.(s, a) ?? true;
          if (ok === true)
            items.push({
              type: "action",
              title: `Suggested: ${r.name}`,
              desc: why(r),
              icon: "★",
              run: () => (close(), C().execute(cmd, a)),
            });
        }
      }
      for (const r of choices) {
        if (cmd.robotFilter && !cmd.robotFilter(r, s, args)) continue;
        if (words.length && !matches(`${r.name} ${r.task} ${r.mode} ${r.kind}`.toLowerCase(), words)) continue;
        if (what === "robots") {
          const it = robotItem(r, () => {
            const c = st.ask.chosen;
            c.has(r.id) ? c.delete(r.id) : c.add(r.id);
            render();
          });
          it.check = st.ask.chosen.has(r.id);
          if (r.controller && r.controller !== s.me) it.disabled = `${r.controller} is flying it`;
          items.push(it);
        } else {
          const a = { ...args, robot: r };
          const ok = cmd.check?.(s, a) ?? true;
          const it = robotItem(r, () => (close(), C().execute(cmd, a)));
          it.disabled = ok === true ? null : ok;
          items.push(it);
        }
      }
      return items;
    }

    const tab = TABS[st.tab];
    const sc = st.scope;
    const scoped = sc.robot || sc.point || sc.op || sc.mark;
    const pool = [];
    for (const cmd of C().list) {
      if (cmd.hidden || !C().exists(cmd)) continue;
      if (cmd.quiet && !q) continue;
      if (tab.groups && !tab.groups.includes(cmd.group)) continue;
      const n = cmd.needs ?? [];
      if (sc.robot && !n.includes("robot") && !n.includes("robots")) continue;
      // A point can also start a line or an area, or pick out something to follow.
      const fromPoint = ["point", "line", "polygon", "target"].some((k) => n.includes(k));
      if (sc.point && !fromPoint && !(sc.mark && n.includes("mark"))) continue;
      if (sc.mark && n.includes("mark") && cmd.markFilter && !cmd.markFilter(sc.mark)) continue;
      if (sc.op && !n.includes("op")) continue;
      if (sc.op && n.includes("robot")) continue;
      const args = { ...sc };
      if (n.includes("mark") && !args.mark) {
        const m = W.mark(s.selectedMark);
        if (m && (!cmd.markFilter || cmd.markFilter(m))) args.mark = m;
      }
      if (sc.mark && !n.includes("mark")) delete args.mark;
      if (n.includes("op") && !args.op) args.op = W.area(s.selectedArea) ?? undefined;
      if (n.includes("robot")) {
        if (!args.robot) args.robot = C().defaultRobot(cmd) ?? undefined;
        if (args.robot && cmd.robotFilter && !cmd.robotFilter(args.robot, s, args)) {
          if (sc.robot) continue;
          args.robot = undefined;
        }
      }
      if (n.includes("robots") && (s.group.size || sc.robot)) args.robots = C().defaultRobots(cmd, args) ?? undefined;
      if (n.includes("robots") && !n.includes("robot") && !sc.robot) delete args.robot;
      const it = cmdItem(cmd, args);
      it.hay = `${it.title} ${it.desc ?? ""} ${cmd.group} ${cmd.id}`.toLowerCase();
      if (words.length && !matches(it.hay, words)) continue;
      pool.push(it);
    }

    if (q) {
      if (!scoped) {
        for (const r of W.robots) if (matches(`${r.name} ${r.task} ${r.kind}`.toLowerCase(), words)) items.push(scopeItem(r));
        for (const a of W.areas) if (matches(`${a.id} ${a.name}`.toLowerCase(), words)) items.push(opItem(a, () => setScope({ op: a })));
        for (const m of [...W.markers, ...W.detections])
          if (matches(`${markTitle(m)} ${m.id}`.toLowerCase(), words)) items.push(markItem(m, () => setScope({ mark: m, point: { x: m.x, y: m.y } })));
      }
      const score = (it) =>
        (it.title.toLowerCase().startsWith(words[0]) ? 4 : 0) + words.filter((w) => it.title.toLowerCase().includes(w)).length * 2 - (it.disabled ? 3 : 0);
      pool.sort((a, b) => score(b) - score(a));
      items.push(...pool);
      if (!items.length) items.push({ type: "empty", title: "Nothing matches." });
      return items;
    }

    // Nothing typed: recents, things to scope to, then everything by group.
    if (!scoped && tab.id === "all" && s.recent.length) {
      items.push({ type: "header", title: "Recent" });
      for (const rc of s.recent) {
        const cmd = C().get(rc.id);
        if (!cmd || !C().exists(cmd)) continue;
        const args = {};
        if (cmd.needs?.includes("robot")) args.robot = W.robot(rc.robot) ?? C().defaultRobot(cmd) ?? undefined;
        if (cmd.needs?.includes("op")) args.op = W.area(s.selectedArea) ?? undefined;
        items.push(cmdItem(cmd, args));
      }
    }
    if (!scoped && (tab.id === "all" || tab.id === "area") && W.areas.length) {
      items.push({ type: "header", title: "Running tasks" });
      for (const a of W.areas) items.push(opItem(a, () => setScope({ op: a })));
    }
    const marks = [...W.markers, ...W.detections];
    if (!scoped && (tab.id === "all" || tab.id === "points") && marks.length) {
      items.push({ type: "header", title: "Markers & detections" });
      for (const m of marks) items.push(markItem(m, () => setScope({ mark: m, point: { x: m.x, y: m.y } })));
    }
    if (!scoped && (tab.id === "all" || tab.id === "robot")) {
      items.push({ type: "header", title: "Robots" });
      for (const r of W.robots) items.push(scopeItem(r));
    }
    for (const g of GROUP_ORDER) {
      const inG = pool.filter((it) => it.cmd.group === g);
      if (!inG.length) continue;
      items.push({ type: "header", title: g });
      items.push(...inG);
    }
    if (!items.length) items.push({ type: "empty", title: "Nothing here." });
    return items;
  }

  function scopeItem(r) {
    const it = robotItem(r, () => setScope({ robot: r }));
    it.title = `${r.name} ›`;
    return it;
  }

  // ---- Rendering -----------------------------------------------------------

  const selectable = (it) => it && !["header", "empty"].includes(it.type);

  function render() {
    const s = S();
    st.items = build();
    const sel = st.items.map((it, i) => (selectable(it) ? i : -1)).filter((i) => i >= 0);
    if (!sel.includes(st.sel)) st.sel = sel[0] ?? -1;
    // Typing a name in a tick list lands on the first match, not on the
    // Continue row, so Enter ticks it.
    if (st.ask?.what === "robots" && st.query && st.items[st.sel]?.primary) {
      const first = sel.find((i) => st.items[i].type === "robot");
      if (first != null) st.sel = first;
    }

    scopeEl.innerHTML = "";
    const chip = (text, color) => {
      const c = el("span", "chip", text);
      if (color) c.style.setProperty("--c", color);
      scopeEl.append(c);
    };
    if (st.scope.robot) chip(`${st.scope.robot.name} ›`, st.scope.robot.color);
    if (st.scope.op) chip(`${st.scope.op.id} ›`, "#7cf0c0");
    if (st.scope.target) chip(`${st.scope.target.name} ›`, "#80b8ff");
    else if (st.scope.mark) chip(`${markTitle(st.scope.mark)} ›`, W.isDetection(st.scope.mark) ? "#ffd84a" : "#ff7ad9");
    else if (st.scope.point) chip(`point ${Math.round(st.scope.point.x)}, ${Math.round(st.scope.point.y)} ›`);
    if (!st.ask && !st.confirming && s.group.size && !st.scope.op) chip(`group of ${s.group.size}`, "#ffffff");
    input.placeholder = st.ask
      ? "Type to filter…"
      : st.scope.robot
        ? `What should ${st.scope.robot.name} do?`
        : st.scope.op
          ? `What about ${st.scope.op.id}?`
          : st.scope.point
            ? "What here?"
            : s.modality === "pad"
              ? "Commands"
              : "Type a command, a robot or a task…";

    tabsEl.innerHTML = "";
    tabsEl.hidden = !!(st.ask || st.confirming);
    if (s.modality === "pad") tabsEl.append(GCS.ui.padGlyph("LB"));
    TABS.forEach((t, i) => {
      const b = el("button", `tab ${i === st.tab ? "on" : ""}`, t.label);
      b.onclick = () => {
        st.tab = i;
        st.sel = 0;
        render();
        input.focus();
      };
      tabsEl.append(b);
    });
    if (s.modality === "pad") tabsEl.append(GCS.ui.padGlyph("RB"));

    listEl.innerHTML = "";
    st.items.forEach((it, i) => {
      if (it.type === "header") return listEl.append(el("div", "pal-header", it.title));
      if (it.type === "empty") return listEl.append(el("div", "pal-empty", it.title));
      const row = el("div", `pal-row ${i === st.sel ? "sel" : ""} ${it.disabled ? "disabled" : ""} ${it.danger ? "danger" : ""} ${it.primary ? "primary" : ""} ${it.type === "chips" ? "chips" : ""}`);
      // A line of small toggles: click one, or with the keys move along
      // the line with left and right and press Enter.
      if (it.type === "chips") {
        row.append(el("span", "chips-title", it.title));
        const line = el("div", "chips-line");
        it.chips.forEach((c, j) => {
          const b = el("button", `chip ${c.on ? "on" : ""} ${j === Math.min(st.chip ?? 0, it.chips.length - 1) ? "at" : ""}`);
          if (c.swatch) {
            const sw = el("span", "swatch");
            sw.style.background = c.swatch;
            b.append(sw);
          }
          b.append(el("span", "", c.label));
          b.onclick = (e) => {
            e.stopPropagation();
            st.sel = i;
            st.chip = j;
            c.run();
            render();
          };
          line.append(b);
        });
        if (!it.chips.some((c) => c.on)) line.append(el("span", "chips-any", it.any));
        row.append(line);
        row.onpointerenter = () => {
          if (st.sel !== i) {
            st.sel = i;
            paintSel();
          }
        };
        return listEl.append(row);
      }
      if (it.check != null) row.append(el("span", `tick ${it.check ? "on" : ""}`, it.check ? "✓" : ""));
      const ico = el("span", "ico", it.icon ?? "");
      if (it.color) ico.style.color = it.color;
      const mid = el("div", "mid");
      mid.append(el("div", "t", it.title));
      if (it.disabled) mid.append(el("div", "d why", it.disabled));
      else if (it.desc) mid.append(el("div", "d", it.desc));
      row.append(ico, mid);
      if (it.cmd) {
        const g = GCS.ui.bindingGlyph(it.cmd);
        if (g) row.append(g);
      }
      row.onpointerenter = () => {
        if (st.sel !== i) {
          st.sel = i;
          paintSel();
        }
      };
      row.onclick = () => activate(it);
      listEl.append(row);
    });
    listEl.children[st.sel]?.scrollIntoView({ block: "nearest" });

    footEl.innerHTML = "";
    const f = (g, t) => {
      const h = el("span", "hint");
      h.append(g, el("span", "", t));
      footEl.append(h);
    };
    const U = GCS.ui;
    const nested = st.scope.robot || st.scope.point || st.scope.op || st.ask;
    const multi = st.ask?.what === "robots";
    if (s.modality === "pad") {
      f(U.padGlyph("Up"), "/");
      f(U.padGlyph("Down"), "move");
      f(U.padGlyph("A"), multi ? "tick" : "run");
      if (multi) f(U.padGlyph("Y"), "continue");
      f(U.padGlyph("B"), nested ? "back" : "close");
      if (!st.ask && !st.confirming) f(U.padGlyph("LB"), "/ RB tabs");
    } else {
      f(U.keyGlyph("ArrowUp"), "/");
      f(U.keyGlyph("ArrowDown"), "move");
      if (st.items[st.sel]?.type === "chips") f(U.keyGlyph("ArrowLeft"), "/"), f(U.keyGlyph("ArrowRight"), "along the row");
      f(U.keyGlyph("Enter"), multi ? "tick" : "run");
      if (multi) f(U.keyGlyph("Ctrl+Enter"), "continue");
      f(U.keyGlyph("Escape"), nested ? "back" : "close");
      if (!st.ask && !st.confirming) f(U.keyGlyph("Tab"), "tabs");
    }
  }

  function paintSel() {
    [...listEl.children].forEach((row, j) => row.classList.toggle("sel", j === st.sel));
  }

  function activate(it) {
    if (!it || !selectable(it)) return;
    if (it.type === "chips") {
      it.chips[Math.min(st.chip ?? 0, it.chips.length - 1)].run();
      return render();
    }
    if (it.disabled) return GCS.app.toast(it.disabled, "warn");
    it.run();
  }

  function move(d) {
    const sel = st.items.map((it, i) => (selectable(it) ? i : -1)).filter((i) => i >= 0);
    if (!sel.length) return;
    const k = sel.indexOf(st.sel);
    const was = st.items[st.sel]?.type === "chips";
    st.sel = sel[(k + d + sel.length) % sel.length];
    // The footer's key hints differ on a chips row, and it is drawn by
    // render(), so coming onto or off one redraws.
    if (was || st.items[st.sel]?.type === "chips") return render();
    paintSel();
    listEl.children[st.sel]?.scrollIntoView({ block: "nearest" });
  }

  function setScope(scope) {
    st.scope = scope;
    st.query = "";
    input.value = "";
    st.tab = 0;
    st.sel = 0;
    render();
  }

  function back() {
    if (st.confirming || st.ask) return close();
    if (st.query) {
      st.query = "";
      input.value = "";
      return render();
    }
    if (st.scope.robot || st.scope.point || st.scope.op) return setScope({});
    close();
  }

  function continueMulti() {
    const it = st.items.find((i) => i.primary);
    if (it) activate(it);
  }

  // ---- API -------------------------------------------------------------------

  function open(opts = {}) {
    st.open = true;
    st.scope = opts.scope ?? {};
    st.ask = opts.ask ?? null;
    st.confirming = opts.confirming ?? null;
    st.query = "";
    st.tab = 0;
    st.sel = 0;
    input.value = "";
    root.hidden = false;
    render();
    // Multi-select starts on the first robot, not on Continue.
    if (st.ask?.what === "robots") move(1);
    input.focus();
  }

  function close() {
    st.open = false;
    root.hidden = true;
    input.blur();
  }

  function onKey(e, k) {
    const cur = st.items[st.sel];
    if (cur?.type === "chips" && (k === "ArrowLeft" || k === "ArrowRight") && !input.value) {
      st.chip = ((st.chip ?? 0) + (k === "ArrowRight" ? 1 : -1) + cur.chips.length) % cur.chips.length;
      render();
    } else if (k === "ArrowDown") move(1);
    else if (k === "ArrowUp") move(-1);
    else if (k === "Ctrl+Enter" && st.ask?.what === "robots") continueMulti();
    else if (k === "Enter") activate(st.items[st.sel]);
    else if (k === "Escape") back();
    else if (k === "Tab" || k === "Shift+Tab") {
      if (st.ask || st.confirming) return true;
      st.tab = (st.tab + (k === "Tab" ? 1 : -1) + TABS.length) % TABS.length;
      st.sel = 0;
      render();
    } else if (k === "Backspace" && !input.value && (st.scope.robot || st.scope.point || st.scope.op)) setScope({});
    else if (k === "Ctrl+K") close();
    else return false;
    return true;
  }

  function onButton(b) {
    if (b === "Down") move(1);
    else if (b === "Up") move(-1);
    else if (b === "A") activate(st.items[st.sel]);
    else if (b === "Y" && st.ask?.what === "robots") continueMulti();
    else if (b === "B") back();
    else if (b === "Menu") close();
    else if ((b === "LB" || b === "RB") && !st.ask && !st.confirming) {
      st.tab = (st.tab + (b === "RB" ? 1 : -1) + TABS.length) % TABS.length;
      st.sel = 0;
      render();
    } else if (b === "X") {
      const it = st.items[st.sel];
      if (it?.type === "robot" && !st.ask) setScope({ robot: it.robot });
      if (it?.type === "op" && !st.ask) setScope({ op: it.op });
      if (it?.type === "mark" && !st.ask) setScope({ mark: it.mark, point: { x: it.mark.x, y: it.mark.y } });
    }
  }

  GCS.palette = {
    open,
    close,
    isOpen: () => st.open,
    onKey,
    onButton,
    refresh: () => st.open && render(),
    askRobot: (cmd, args) => open({ ask: { what: "robot", cmd, args } }),
    askRobots: (cmd, args, preset = []) =>
      open({ ask: { what: "robots", cmd, args, chosen: new Set(preset.filter((r) => !cmd.robotFilter || cmd.robotFilter(r, S(), args)).map((r) => r.id)) } }),
    askOp: (cmd, args) => open({ ask: { what: "op", cmd, args } }),
    askTarget: (cmd, args) => open({ ask: { what: "target", cmd, args } }),
    askMark: (cmd, args) => open({ ask: { what: "mark", cmd, args } }),
    confirm: (cmd, args, go) => open({ confirming: { cmd, args, go } }),
  };
})();
