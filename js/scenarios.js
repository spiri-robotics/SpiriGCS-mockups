// Scenarios: a button that arranges the simulator into a situation worth
// showing someone. Nothing here is new machinery. The people, the survey
// task, the detector, the follow task and the alerts are all the mockup's
// own; a scenario only decides where everyone starts, what the fleet is
// told to do, and what counts as the end of the story.
//
// Lost child is the first one, for search-and-rescue and police. The arc it
// is built around is the one that makes the product worth buying: a sweep
// over woodland, a first glimpse too poor to act on, and a second pass that
// turns it into something certain enough to send people to.

(function () {
  const W = GCS.world;
  const toast = (t, k) => GCS.ui?.toast?.(t, k);

  // The search area is the park itself, taken from the map: Camp Hill
  // Cemetery, which is the densest tree cover on the map and where a
  // camera forty metres up makes out about a third of the ground only
  // partly. It used to be a rectangle I typed in that sat inside one
  // corner of it and matched nothing on the ground, which is not how
  // anybody draws a search area.
  const PARK = "Camp Hill Cemetery";
  function wood() {
    const g = GCS.citadel.ground.find((x) => x.name === PARK);
    if (g) return g.pts.map((q) => [q[0], q[1]]);
    // Whatever park near there has the most trees in it, if the name ever
    // changes under us.
    let best = null;
    for (const x of GCS.citadel.ground) {
      if (!["park", "cemetery", "garden", "grass"].includes(x.kind)) continue;
      const xs = x.pts.map((q) => q[0]);
      const ys = x.pts.map((q) => q[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      if (cx < -720 || cx > -320 || cy < -760 || cy > -330) continue;
      const n = W.trees.filter((t) => t.x > Math.min(...xs) && t.x < Math.max(...xs) && t.y > Math.min(...ys) && t.y < Math.max(...ys)).length;
      if (!best || n > best.n) best = { pts: x.pts.map((q) => [q[0], q[1]]), n };
    }
    return best ? best.pts : [];
  }
  const bboxOf = (pts) => ({
    x0: Math.min(...pts.map((q) => q[0])),
    x1: Math.max(...pts.map((q) => q[0])),
    y0: Math.min(...pts.map((q) => q[1])),
    y1: Math.max(...pts.map((q) => q[1])),
  });
  const inPoly = (pts, x, y) => {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  // Cutting the park into sectors means cutting the park, not drawing boxes
  // over it: each sector is the polygon clipped to a strip, so the sectors
  // have the park's own edges and between them they are the park exactly.
  function clipAxis(pts, v, axis, keepBelow) {
    const out = [];
    const inside = (q) => (keepBelow ? q[axis] <= v : q[axis] >= v);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const ia = inside(a);
      const ib = inside(b);
      if (ia) out.push(a);
      if (ia !== ib && b[axis] !== a[axis]) {
        const t = (v - a[axis]) / (b[axis] - a[axis]);
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    return out;
  }
  function sectorsOf(pts, n) {
    const b = bboxOf(pts);
    const axis = b.x1 - b.x0 >= b.y1 - b.y0 ? 0 : 1;
    const lo = axis ? b.y0 : b.x0;
    const hi = axis ? b.y1 : b.x1;
    const step = (hi - lo) / n;
    const out = [];
    for (let i = 0; i < n; i++) {
      let strip = clipAxis(pts, lo + i * step, axis, false);
      if (strip.length > 2) strip = clipAxis(strip, lo + (i + 1) * step, axis, true);
      if (strip.length > 2) out.push(strip);
    }
    return out;
  }

  // Good enough to be worth a person's attention, and nothing more than
  // that. Nothing here confirms anything on its own: one good frame through
  // a gap in the branches is not a confirmation, and a system that treats it
  // as one is the system that sends a search team to a deer. Above this the
  // operator gets the picture and the question.
  const ASK = 0.45;

  let run = null;

  function clear() {
    if (!run) return;
    for (const id of run.areas) {
      const a = W.area(id);
      if (a) W.removeArea(a);
    }
    for (const id of run.people ?? [run.child]) {
      const i = W.people.findIndex((p) => p.id === id);
      if (i >= 0) W.people.splice(i, 1);
      for (const d of [...W.detections]) if (d.person === id) W.detections.splice(W.detections.indexOf(d), 1);
    }
    run = null;
  }

  // Where in the wood to put them. Dropping the child in the middle of the
  // box and hoping is how the first version of this ended: the first pass
  // saw them at 89% and the search was over in seventy seconds, which
  // demonstrates nothing. So the spot is chosen by what a camera overhead
  // would make of it, and the one taken is thick enough that a pass
  // straight over is not enough on its own. Deterministic, so the demo runs
  // the same way twice.
  function hidingPlace(poly) {
    const b = bboxOf(poly);
    const mid = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
    let best = null;
    for (let x = b.x0 + 8; x < b.x1 - 8; x += 6) {
      for (let y = b.y0 + 8; y < b.y1 - 8; y += 6) {
        if (!inPoly(poly, x, y)) continue;
        const gz = W.groundZ(x, y);
        const q = W.sightQuality(x, y, gz + 42, x, y, gz + 0.9);
        // Under cover, but not somewhere nothing could ever see them.
        if (q < 0.12 || q > 0.45) continue;
        const d = (x - mid.x) ** 2 + (y - mid.y) ** 2;
        if (!best || d < best.d) best = { x, y, q, d };
      }
    }
    return best ?? { x: mid.x, y: mid.y, q: 1 };
  }

  function lostChild() {
    clear();
    // Off the paths, in the trees, drifting slowly the way a lost child
    // does rather than walking a route the way everyone else here does.
    const poly = wood();
    const spot = hidingPlace(poly);
    const child = {
      id: "child",
      x: spot.x,
      y: spot.y,
      hdg: 2.2,
      wander: 0.45,
      // They stay in the thick of it: a child who drifts into the open in
      // the first minute is a search that answers itself.
      keepIn: { x0: spot.x - 26, x1: spot.x + 26, y0: spot.y - 26, y1: spot.y + 26 },
      child: true,
      clothes: [214, 69, 54],
    };
    W.people.push(child);

    // A task here puts one aircraft on station and holds the rest as relief:
    // assigning four drones to one survey does not make four of them search,
    // it makes one search and three wait. That is right for a watch and
    // wrong for a search, so the park is cut into sectors and each gets its
    // own sweep, which is how it would be run with people on the ground too.
    const sectors = 3;
    const fleet = W.robots
      .filter((r) => r.kind === "mu" && r.battery > 45 && r.controller == null && r.mode !== "RTL")
      .sort((a, b) => b.battery - a.battery)
      .slice(0, sectors * 2);
    // Not unassigned here: addArea assigns them, and assign is what
    // remembers the job each one is being taken off so it can go back to it.

    const strips = sectorsOf(poly, sectors);
    const areas = [];
    for (let i = 0; i < strips.length; i++) {
      // Two aircraft to a sector: one sweeping, one to take over when its
      // battery goes, so no part of the park stops being looked at.
      const crew = fleet.slice(i * 2, i * 2 + 2);
      const a = W.addArea({
        kind: "survey",
        geom: { type: "area", pts: strips[i].map((q) => [Math.round(q[0] * 10) / 10, Math.round(q[1] * 10) / 10]) },
        robots: crew,
        name: `Search sector ${i + 1}`,
        // Two each while it is looking, none once she is found: one aircraft
        // holds her and the rest go back to the jobs they were taken off.
        crew: { find: crew.length, hold: 0 },
      });
      // Lower than a mapping survey: the camera has to see under the canopy,
      // not photograph the top of it.
      a.alt = 42;
      areas.push(a);
    }
    const search = areas.find((a) => inPoly(a.geom.pts, child.x, child.y)) ?? areas[0];

    // Every glimpse matters on a search, including the ones that turn out to
    // be nothing, so the thresholds go to the profile that says so.
    W.setAlertProfile?.("close");

    run = { kind: "lost-child", child: child.id, people: [child.id], areas: areas.map((a) => a.id), search: search.id, best: 0, firstSeen: null, found: false, started: W.t, cover: spot.q };
    GCS.app?.selectArea?.(search.id, { fly: true });
    toast("Scenario: a child is missing in the park. The fleet is sweeping it. Watch the detections: under the trees they come back weak.", "warn");
    return run;
  }

  // Put the picture in front of the operator. A fresh frame, not the one
  // taken when the detection was first made: by now the aircraft may have a
  // better angle, and if it does not, that is worth seeing too.
  function ask(det) {
    GCS.app?.snapshot?.(det);
    const by = W.robot(det.by);
    const away = Math.round(W.t - (run.started ?? W.t));
    GCS.ui?.askConfirm?.({
      title: `Possible match · ${Math.round(det.conf * 100)}%`,
      sub: `${by ? by.name : "GCS"} · ${det.sight != null ? `${Math.round(det.sight * 100)}% of the subject in view` : "partly obscured"} · ${Math.floor(away / 60)}:${String(away % 60).padStart(2, "0")} into the search`,
      img: det.snap,
      actions: [
        { label: "Yes", kind: "yes", run: () => (run.confirmed = det.id) },
        {
          label: "Closer look",
          kind: "",
          run: () => {
            // A maybe means stay on them. Sending the aircraft round for a
            // better angle is no use if the subject has walked out of the
            // frame by the time it gets there, so the aircraft holds what it
            // has while it works out what it is looking at. The task says
            // unconfirmed, because that is what it is.
            const r = W.robot(det.by);
            if (r) {
              if (!run.hold) {
                const a = W.addArea({ kind: "follow", geom: { type: "object", ref: det.id }, robots: [r], name: "Unconfirmed contact" });
                a.alt = 34;
                run.areas.push(a.id);
                run.hold = a.id;
              }
              r.circle = true;
              W.sayCircling?.(r);
            }
            run.asked = null;
            run.askAgain = W.t + 20;
          },
        },
        {
          label: "No",
          kind: "no",
          run: () => {
            // Let go of it as well as ruling it out: an aircraft held on
            // something the operator has just said is not the child is an
            // aircraft not searching.
            if (run.hold) {
              const a = W.area(run.hold);
              if (a) W.removeArea(a);
              run.areas = run.areas.filter((x) => x !== run.hold);
              run.hold = null;
            }
            W.removeMark?.(det);
            W.alert(null, "info", `scenario-ruled-out-${det.id}`, `${det.id} ruled out by the operator · search continues`, { x: det.x, y: det.y });
            run.asked = null;
          },
        },
      ],
    });
  }

  // Runs with the simulator. Watches what the detector makes of the child
  // and decides when the search is over.
  function tick() {
    if (!run) return;
    if (run.kind === "wander-off") return tickWanderOff();
    if (run.found) return;
    const det = W.detections.find((d) => d.person === run.child);
    if (!det) return;
    if (!run.firstSeen) {
      run.firstSeen = W.t;
      W.alert(W.robot(det.by), "warn", "child-contact", `Possible contact in the search area (${Math.round(det.conf * 100)}%) · not confirmed`, { x: det.x, y: det.y });
    }
    run.best = Math.max(run.best, det.conf);

    // Worth putting in front of a person, not worth acting on. The ground
    // station does not get to decide this: it has a partly obscured figure
    // under a tree at sixty per cent, and the question of whether that is
    // the child is the operator's. So it shows the picture and asks.
    if (run.askAgain && W.t > run.askAgain) run.askAgain = null;
    if (det.conf >= ASK && !run.asked && !run.askAgain && !GCS.ui?.confirmOpen?.()) {
      run.asked = det.id;
      ask(det);
    }
    if (!run.confirmed) return;

    // Confirmed by a person. The aircraft that has the best look stays on
    // them and the rest keep sweeping, because a single camera on a moving
    // child is one tree away from losing them again.
    run.found = true;
    const by = W.robot(det.by);
    // If a closer look already put an aircraft on them, that is the task;
    // it only needed a name it could stand behind.
    const held = run.hold && W.area(run.hold);
    const hold = held ?? W.addArea({ kind: "follow", geom: { type: "object", ref: det.id }, robots: by ? [by] : [], name: "Child found" });
    hold.name = "Child found";
    hold.crew = { find: 1, hold: 1 };
    if (!held) run.areas.push(hold.id);

    // The search is over. Everything that was looking stands down to what
    // the task says it wants now, and each aircraft goes back to whatever
    // it was doing before the search borrowed it.
    const sent = [];
    for (const id of run.areas) {
      const a = W.area(id);
      if (!a || a === hold) continue;
      for (const m of W.standDown(a, a.crew?.hold ?? 0)) sent.push(m);
      if (!a.robots.length) W.removeArea(a);
    }
    run.areas = run.areas.filter((id) => W.area(id));
    const back = sent.filter((m) => m.to).length;
    if (sent.length)
      W.alert(null, "info", "scenario-standdown", `Search stood down · ${sent.length} aircraft released${back ? `, ${back} back on their previous tasks` : ""}`, { x: det.x, y: det.y });
    W.alert(by, "crit", "child-found", `Child found (${Math.round(det.conf * 100)}%) · ${by ? by.name : "GCS"} holding, ${Math.round((W.t - run.started) / 60)} min into the search`, { x: det.x, y: det.y });
    GCS.app?.selectArea?.(hold.id, { fly: true });
    toast(`Found: ${Math.round(det.conf * 100)}% after ${Math.round(W.t - run.started)} s of searching.`, "ok");
  }

  // ---- Wandered off the grounds -------------------------------------------
  //
  // The second one, for police and for anyone running a school, a day camp
  // or a care home. A child leaves a playground on the Common and walks
  // seven blocks down Cogswell Street. Somebody is waiting; they stop
  // together, and then both move off at an adult's pace.
  //
  // What this is built to show is the hand-off, not the chase. The GCS
  // raises what it can see and a person decides what to do about it; it
  // never puts an aircraft onto anybody by itself. Following someone across
  // a town on a machine's own judgement is the version of this that ends up
  // in a newspaper, and it is also the version that is wrong.
  //
  // It is honest about what it knows, too: the alerts about the meeting and
  // the walk away only fire while an aircraft actually has them in view. Do
  // nothing after the first alert and the story goes quiet, which is what
  // would happen.

  const PREMISES = { x: -553, y: 95, r: 58, name: "the playground" };
  // How far she gets before the meeting. Whatever the street actually
  // offers, up to this: Cogswell gives about 270 m from the Common, which
  // is three blocks and four and a half minutes at a child's pace.
  const WALK = 430;
  const PACE = { child: 1.15, pair: 1.65 };

  // A polyline with its cumulative lengths, so a walker can be put at a
  // distance along it.
  function measure(pts) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return { pts, cum, L: cum[cum.length - 1] };
  }
  function at(route, s) {
    const { pts, cum } = route;
    const d = Math.max(0, Math.min(s, route.L));
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const f = (d - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
    const x = pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f;
    const y = pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f;
    const dx = pts[i][0] - pts[i - 1][0];
    const dy = pts[i][1] - pts[i - 1][1];
    const L = Math.hypot(dx, dy) || 1;
    return { x, y, ux: dx / L, uy: dy / L };
  }
  const bearing = (route) => {
    const a = at(route, 0);
    const b = at(route, route.L);
    return Math.atan2(b.x - a.x, b.y - a.y);
  };
  const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
  const compass = (hdg) => COMPASS[Math.round((((hdg * 180) / Math.PI + 360) % 360) / 45) % 8];

  // The street they walk down: the longest one that comes near the grounds,
  // taken in the direction that leads away from them.
  function streetFrom(p) {
    const near = (r) => Math.min(...r.pts.map((q) => Math.hypot(q[0] - p.x, q[1] - p.y)));
    const road = W.roads
      .filter((r) => r.pts && r.pts.length > 2 && r.car && near(r) < 110)
      .map((r) => ({ r, m: measure(r.pts), d: near(r) }))
      .sort((a, b) => b.m.L - a.m.L)[0];
    if (!road) return null;
    // Where on it they join, and which way is away.
    let s0 = 0;
    let best = Infinity;
    for (let s = 0; s <= road.m.L; s += 5) {
      const q = at(road.m, s);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < best) (best = d), (s0 = s);
    }
    const forward = road.m.L - s0 > s0;
    const pts = [];
    for (let k = 0; k <= WALK; k += 10) {
      const s = forward ? s0 + k : s0 - k;
      if (s < 0 || s > road.m.L) break;
      const q = at(road.m, s);
      // On the pavement, not down the middle of the road.
      const side = (road.r.w ?? 8) / 2 + 1.8;
      pts.push([q.x + q.uy * side, q.y - q.ux * side]);
    }
    return pts.length > 3 ? { route: measure(pts), name: road.r.name || "the street" } : null;
  }

  // Where they go once they are together: a street off the one they are on,
  // so the change of direction is something you can see rather than a line
  // in an alert.
  function turnOff(from, heading) {
    const near = (r) => Math.min(...r.pts.map((q) => Math.hypot(q[0] - from.x, q[1] - from.y)));
    for (const r of W.roads.filter((x) => x.pts && x.pts.length > 1 && near(x) < 65).sort((a, b) => near(a) - near(b))) {
      const m = measure(r.pts);
      if (m.L < 70) continue;
      for (const dir of [1, -1]) {
        const a = at(m, dir > 0 ? 0 : m.L);
        const b = at(m, dir > 0 ? m.L : 0);
        const h = Math.atan2(b.x - a.x, b.y - a.y);
        let diff = Math.abs(((h - heading + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
        if (diff < 0.9 || diff > 2.3) continue;
        const pts = [];
        for (let k = 0; k <= Math.min(m.L, 260); k += 10) pts.push([at(m, dir > 0 ? k : m.L - k).x, at(m, dir > 0 ? k : m.L - k).y]);
        return measure(pts);
      }
    }
    return null;
  }

  function wanderOff() {
    clear();
    const leg = streetFrom(PREMISES);
    if (!leg) {
      toast("No street near the grounds to walk down: scenario not started.", "warn");
      return null;
    }
    const child = { id: "child", x: PREMISES.x + 14, y: PREMISES.y - 10, hdg: 0, wander: 0, child: true, clothes: [214, 69, 54] };
    // Waiting where the walk ends, which is where the story turns.
    const meet = at(leg.route, leg.route.L - 26);
    const adult = { id: "stranger", x: meet.x + 7, y: meet.y + 5, hdg: 0, wander: 0, clothes: [38, 38, 44] };
    W.people.push(child, adult);

    // One aircraft over the grounds, which is all anybody would have: the
    // point of the demo is what happens when the thing being watched leaves
    // the thing being watched.
    const r = W.robots
      .filter((x) => x.kind === "mu" && x.battery > 45 && x.controller == null && x.mode !== "RTL")
      .sort((a, b) => b.battery - a.battery)[0];
    const watch = W.addArea({
      kind: "watch",
      geom: { type: "point", x: PREMISES.x, y: PREMISES.y },
      robots: r ? [r] : [],
      name: "Overwatch: grounds",
    });
    watch.alt = 38;

    W.setAlertProfile?.("close");
    run = {
      kind: "wander-off",
      child: child.id,
      adult: adult.id,
      people: [child.id, adult.id],
      areas: [watch.id],
      leg,
      away: turnOff(meet, bearing(leg.route)),
      phase: "onsite",
      s: 0,
      t0: W.t,
      lastT: W.t,
      said: {},
    };
    GCS.app?.selectArea?.(watch.id, { fly: true });
    toast(`Scenario: a child is on ${PREMISES.name} with one aircraft overhead. Watch what the GCS does when she leaves, and what it waits for you to decide.`, "warn");
    return run;
  }

  // Does anything actually have eyes on them right now? The alerts below
  // depend on it: a ground station that narrates what it cannot see is
  // worse than one that says nothing.
  const inView = (id) => {
    const d = W.detections.find((x) => x.person === id);
    return d && W.t - d.t < 5 ? d : null;
  };

  function say(key, level, text, where, det) {
    if (run.said[key]) return;
    run.said[key] = W.t;
    const a = W.alert(null, level, `scenario-${key}`, text, where);
    if (a && det) a.det = det.id;
    return a;
  }

  function place(p, q, hdg) {
    p.x = q.x;
    p.y = q.y;
    p.hdg = hdg;
  }

  function tickWanderOff() {
    const dt = W.t - run.lastT;
    run.lastT = W.t;
    if (!(dt > 0)) return;
    const child = W.people.find((p) => p.id === run.child);
    const adult = W.people.find((p) => p.id === run.adult);
    if (!child || !adult) return;
    const route = run.leg.route;
    const head = bearing(route);

    if (run.phase === "onsite") {
      // On the grounds, going nowhere in particular, for long enough that
      // whoever is watching has settled into thinking nothing is happening.
      child.x = PREMISES.x + Math.sin(W.t * 0.4) * 11;
      child.y = PREMISES.y + Math.cos(W.t * 0.52) * 9;
      child.hdg = W.t * 0.4;
      if (W.t - run.t0 > 10) run.phase = "walking";
      return;
    }

    if (run.phase === "walking") {
      run.s = Math.min(route.L - 26, run.s + PACE.child * dt);
      const q = at(route, run.s);
      place(child, q, Math.atan2(q.ux, q.uy));
      const gone = Math.hypot(child.x - PREMISES.x, child.y - PREMISES.y);
      if (gone > PREMISES.r) {
        const seen = inView(run.child);
        say("left", "warn", `Child has left ${PREMISES.name}, walking ${compass(head)} on ${run.leg.name}`, { x: child.x, y: child.y }, seen);
        // The hand-off. The aircraft is over the grounds and she is walking
        // away from them, and whether anything follows her is a decision
        // with a person's name on it, not a threshold.
        if (seen && !run.askedFollow && !GCS.ui?.confirmOpen?.()) {
          run.askedFollow = true;
          GCS.app?.snapshot?.(seen);
          GCS.ui?.askConfirm?.({
            title: "Child leaving the grounds",
            sub: `${Math.round(gone)} m out, walking ${compass(head)} on ${run.leg.name}. Overwatch is on the grounds, not on her.`,
            img: seen.snap,
            actions: [
              {
                label: "Follow her",
                kind: "yes",
                run: () => {
                  const r = W.robots.find((x) => x.area === run.areas[0]) ?? W.robots.find((x) => x.kind === "mu" && x.alt > 1);
                  if (!r) return;
                  const a = W.addArea({ kind: "follow", geom: { type: "object", ref: seen.id }, robots: [r], name: "Following the child" });
                  a.alt = 34;
                  run.areas.push(a.id);
                  run.following = a.id;
                  GCS.app?.selectArea?.(a.id, { fly: true });
                  toast(`${r.name} following. The grounds are no longer watched.`, "warn");
                },
              },
              { label: "Stay on the grounds", kind: "no", run: () => toast("Overwatch held on the grounds.", "ok") },
            ],
          });
        }
      }
      if (run.s >= route.L - 27) {
        run.phase = "meeting";
        run.metAt = null;
      }
      return;
    }

    if (run.phase === "meeting") {
      // The adult closes the last few metres; they stand together.
      const dx = child.x - adult.x;
      const dy = child.y - adult.y;
      const d = Math.hypot(dx, dy);
      if (d > 2.2) {
        adult.x += (dx / d) * 1.1 * dt;
        adult.y += (dy / d) * 1.1 * dt;
        adult.hdg = Math.atan2(dx, dy);
      } else if (!run.metAt) run.metAt = W.t;
      if (run.metAt) {
        // Stated as what it is. Whose adult this is, and whether any of it
        // is wrong, is not the ground station's to say.
        say(
          "met",
          "warn",
          `Child has stopped on ${run.leg.name} and been joined by an adult`,
          { x: child.x, y: child.y },
          inView(run.child),
        );
        if (W.t - run.metAt > 9) {
          run.phase = "away";
          run.aw = 0;
          // Nothing to turn onto: they go back the way she came, which is
          // its own kind of wrong and reads the same on the map.
          if (!run.away) {
            const pts = [];
            for (let k = run.s; k > Math.max(0, run.s - 240); k -= 10) {
              const q = at(route, k);
              pts.push([q.x, q.y]);
            }
            run.back = measure(pts.length > 2 ? pts : [[child.x, child.y], [child.x + 1, child.y]]);
          }
        }
      }
      return;
    }

    if (run.phase === "away") {
      // Whatever they walk now has to start where they are standing. The
      // first version fell back to the street they came down and sent them
      // back to the playground to do it again.
      const path = run.away ?? run.back;
      run.aw = Math.min(path.L - 2, run.aw + PACE.pair * dt);
      const q = at(path, run.aw);
      place(child, q, Math.atan2(q.ux, q.uy));
      place(adult, { x: q.x + 1.6 * q.uy, y: q.y - 1.6 * q.ux }, Math.atan2(q.ux, q.uy));
      const turned = run.away ? `, turning off ${run.leg.name}` : "";
      say(
        "away",
        "crit",
        `Child and the adult moving off together at ${PACE.pair.toFixed(1)} m/s${turned}`,
        { x: child.x, y: child.y },
        inView(run.child),
      );
      if (run.aw >= path.L - 3) run.phase = "gone";
    }
  }

  const ALL = { "lost-child": lostChild, "wander-off": wanderOff };

  GCS.scenarios = { lostChild, wanderOff, clear, tick, state: () => run, start: (id) => ALL[id]?.(), ALL, wood };

  // ?scenario=lost-child opens straight into it, so a link is the whole
  // setup: nothing to find in a menu with someone watching over your
  // shoulder. Waits for the app to have built its map and panels.
  const wanted = new URLSearchParams(location.search).get("scenario");
  if (wanted && ALL[wanted]) setTimeout(() => ALL[wanted](), 1200);
})();
