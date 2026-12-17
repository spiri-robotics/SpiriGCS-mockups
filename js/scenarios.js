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

  // The densest tree cover on the map, around Camp Hill Cemetery and the
  // Public Gardens. Measured there with a camera 40 m up and 30 m to the
  // side: it makes out about a third of the ground only partly, and a tenth
  // of it too poorly to report at all. That is what gives a search
  // something to do. The trees are the map's own, not added for this.
  const WOOD = { x0: -600, x1: -405, y0: -640, y1: -435 };
  const corners = (b) => [
    [b.x0, b.y0],
    [b.x1, b.y0],
    [b.x1, b.y1],
    [b.x0, b.y1],
  ];

  // Confident enough to send people to. Below this the operator has a
  // contact, not a child. It also has to hold: one good frame through a gap
  // in the branches is not a confirmation, and a system that calls it on one
  // is the system that sends a search team to a deer.
  const FOUND = 0.75;
  const HOLD = 4;

  let run = null;

  function clear() {
    if (!run) return;
    for (const id of run.areas) {
      const a = W.area(id);
      if (a) W.removeArea(a);
    }
    const i = W.people.findIndex((p) => p.id === run.child);
    if (i >= 0) W.people.splice(i, 1);
    for (const d of [...W.detections]) if (d.person === run.child) W.detections.splice(W.detections.indexOf(d), 1);
    run = null;
  }

  // Where in the wood to put them. Dropping the child in the middle of the
  // box and hoping is how the first version of this ended: the first pass
  // saw them at 89% and the search was over in seventy seconds, which
  // demonstrates nothing. So the spot is chosen by what a camera overhead
  // would make of it, and the one taken is thick enough that a pass
  // straight over is not enough on its own. Deterministic, so the demo runs
  // the same way twice.
  function hidingPlace() {
    const mid = { x: (WOOD.x0 + WOOD.x1) / 2, y: (WOOD.y0 + WOOD.y1) / 2 };
    let best = null;
    for (let x = WOOD.x0 + 12; x < WOOD.x1 - 12; x += 6) {
      for (let y = WOOD.y0 + 12; y < WOOD.y1 - 12; y += 6) {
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
    const spot = hidingPlace();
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
    for (const r of fleet) if (r.area) W.unassign(r);

    const span = (WOOD.x1 - WOOD.x0) / sectors;
    const areas = [];
    for (let i = 0; i < sectors; i++) {
      const b = { x0: WOOD.x0 + i * span, x1: WOOD.x0 + (i + 1) * span, y0: WOOD.y0, y1: WOOD.y1 };
      // Two aircraft to a sector: one sweeping, one to take over when its
      // battery goes, so no part of the park stops being looked at.
      const crew = fleet.slice(i * 2, i * 2 + 2);
      const a = W.addArea({
        kind: "survey",
        geom: { type: "area", pts: corners(b) },
        robots: crew,
        name: `Search sector ${i + 1}`,
      });
      // Lower than a mapping survey: the camera has to see under the canopy,
      // not photograph the top of it.
      a.alt = 42;
      areas.push(a);
    }
    const search = areas.find((a) => {
      const xs = a.geom.pts.map((p) => p[0]);
      return child.x >= Math.min(...xs) && child.x <= Math.max(...xs);
    }) ?? areas[0];

    // Every glimpse matters on a search, including the ones that turn out to
    // be nothing, so the thresholds go to the profile that says so.
    W.setAlertProfile?.("close");

    run = { child: child.id, areas: areas.map((a) => a.id), search: search.id, best: 0, firstSeen: null, found: false, started: W.t, cover: spot.q };
    GCS.app?.selectArea?.(search.id, { fly: true });
    toast("Scenario: a child is missing in the park. The fleet is sweeping it. Watch the detections: under the trees they come back weak.", "warn");
    return run;
  }

  // Runs with the simulator. Watches what the detector makes of the child
  // and decides when the search is over.
  function tick() {
    if (!run || run.found) return;
    const det = W.detections.find((d) => d.person === run.child);
    if (!det) return;
    if (!run.firstSeen) {
      run.firstSeen = W.t;
      W.alert(W.robot(det.by), "warn", "child-contact", `Possible contact in the search area (${Math.round(det.conf * 100)}%) · not confirmed`, { x: det.x, y: det.y });
    }
    run.best = Math.max(run.best, det.conf);
    if (det.conf < FOUND) {
      run.holding = null;
      return;
    }
    run.holding = run.holding ?? W.t;
    if (W.t - run.holding < HOLD) return;

    // Confirmed. The aircraft that has the best look stays on them and the
    // rest keep sweeping, because a single camera on a moving child is one
    // tree away from losing them again.
    run.found = true;
    const by = W.robot(det.by);
    const hold = W.addArea({
      kind: "follow",
      geom: { type: "object", ref: det.id },
      robots: by ? [by] : [],
      name: "Child found",
    });
    run.areas.push(hold.id);
    W.alert(by, "crit", "child-found", `Child found (${Math.round(det.conf * 100)}%) · ${by ? by.name : "GCS"} holding, ${Math.round((W.t - run.started) / 60)} min into the search`, { x: det.x, y: det.y });
    GCS.app?.selectArea?.(hold.id, { fly: true });
    toast(`Found: ${Math.round(det.conf * 100)}% after ${Math.round(W.t - run.started)} s of searching.`, "ok");
  }

  const ALL = { "lost-child": lostChild };

  GCS.scenarios = { lostChild, clear, tick, state: () => run, start: (id) => ALL[id]?.(), ALL, WOOD };

  // ?scenario=lost-child opens straight into it, so a link is the whole
  // setup: nothing to find in a menu with someone watching over your
  // shoulder. Waits for the app to have built its map and panels.
  const wanted = new URLSearchParams(location.search).get("scenario");
  if (wanted && ALL[wanted]) setTimeout(() => ALL[wanted](), 1200);
})();
