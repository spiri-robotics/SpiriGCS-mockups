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

  let run = null;

  function clear() {
    if (!run) return;
    for (const id of run.areas) {
      const a = W.area(id);
      if (a) W.removeArea(a);
    }
    for (const id of run.marks ?? []) {
      const m = W.mark(id);
      if (m) W.removeMark(m);
    }
    // The scenario's car, if it put one on the road.
    if (run.car) {
      W.traffic = W.traffic.filter((c) => c.id !== run.car);
      for (const d of [...W.detections]) if (d.car === run.car) W.detections.splice(W.detections.indexOf(d), 1);
    }
    run.undo?.();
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

  const PORTRAIT = "portraits/missing-child.png";
  const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`;

  // The end of a scenario, said out loud: what happened, how long it took,
  // and whether that was the result you were after. They are demos, and
  // they are also the nearest thing here to a drill, and a drill that does
  // not tell you how you did is only a film.
  function result(ok, title, lines, again) {
    run.result = { ok, title, t: W.t };
    GCS.ui?.askConfirm?.({
      title: `${ok ? "✓" : "✗"} ${title}`,
      sub: lines.filter(Boolean).join("\n"),
      actions: [
        { label: "Done", kind: ok ? "yes" : "", run: () => {} },
        { label: "Run it again", kind: "", run: again },
      ],
    });
  }

  function lostChild() {
    clear();
    // She is already out there: the child who lives in these parks. The
    // scenario is about finding her where she is, not about adding a second
    // one, which would have two children under the same trees and the
    // search confirming the wrong one.
    const resident = W.people.find((q) => q.id === "child" && q.roam);
    const poly = resident ? resident.roam.parks[resident.roam.at] : wood();
    const spot = resident ? { x: resident.x, y: resident.y, q: null } : hidingPlace(poly);
    const child = resident ?? {
      id: "lost-child",
      x: spot.x,
      y: spot.y,
      hdg: 2.2,
      wander: 0.45,
      keepIn: { x0: spot.x - 26, x1: spot.x + 26, y0: spot.y - 26, y1: spot.y + 26 },
      child: true,
      clothes: [214, 69, 54],
      legs: [60, 70, 160],
      pack: true,
      face: PORTRAIT,
    };
    if (!resident) W.people.push(child);
    const park = GCS.citadel.ground.find((g) => g.pts.length === poly.length && g.pts[0][0] === poly[0][0] && g.pts[0][1] === poly[0][1])?.name ?? "the park";

    // Where she was last seen: the edge of the park nearest the town, which
    // is where a parent would have been standing. Not where she is now.
    const xs = poly.map((q) => q[0]);
    const ys = poly.map((q) => q[1]);
    const mid = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    const gate = poly.reduce((best, q) => (q[0] > best[0] ? q : best), poly[0]);
    const last = { x: gate[0] + (mid.x - gate[0]) * 0.18, y: gate[1] + (mid.y - gate[1]) * 0.18 };
    const mark = W.addMarker(last.x, last.y, "REPORT", "Last seen");
    GCS.app?.toggleLayer?.("markers", true);

    // Every glimpse matters on a search, including the ones that turn out to
    // be nothing, so the thresholds go to the profile that says so.
    W.setAlertProfile?.("close");

    run = { kind: "lost-child", child: child.id, people: resident ? [] : [child.id], areas: [], marks: [mark.id], best: 0, firstSeen: null, found: false, started: W.t, cover: spot.q, poly, park, last, ago: 10, wrong: 0 };

    // It starts the way it would: with a report, not with a search already
    // running. What happens next is the operator's.
    const what = "Girl, about 6. Red top, blue trousers, dark backpack.";
    W.alert(null, "crit", "scenario-report", `Missing child reported · ${what} Last seen 10 min ago in ${park}`, last);
    GCS.ui?.askConfirm?.({
      title: "Missing child reported",
      sub: `${what}\nLast seen 10 minutes ago in ${park}, on foot, alone.\nReported by her mother at the gate. The place is marked on the map.`,
      img: PORTRAIT,
      caption: "From the report · an illustration, not a photograph of anyone",
      actions: [
        { label: "Send search", kind: "yes", run: sendSearch },
        { label: "Plan it first", kind: "", run: planSearch },
        { label: "Later", kind: "", run: () => toast("The report is in the alert log. Start a survey round the last-seen marker when you are ready: Shift+S, then C for a circle.", "warn") },
      ],
    });
    return run;
  }

  // The snow world's scenario: two people overdue, together, somewhere in
  // the stands north of the trail. The same shape as the missing child (a
  // report, a search the operator plans, a confirmation, a result) over
  // country where the only other warm things are animals, and where the
  // thermal camera is the one that finds them.
  function lostPair() {
    clear();
    const stand = (name) => GCS.citadel.ground.find((g) => g.name === name)?.pts.map((q) => [q[0], q[1]]);
    const north = stand("North woods");
    if (!north) return toast("This scenario belongs to the snow world: add ?world=snow to the address", "warn");
    // Where they were last heard from: on the trail, south of the stand.
    const last = { x: -300, y: 120 };
    // About 100 m on from there, 30 m inside the stand's near edge. They
    // were 270 m off, in the middle of it, which no search centred on the
    // report could reach quickly.
    // Slow, and staying in the one stand: people who are lost and cold do
    // not cover ground.
    const lead = { id: "lost-1", x: last.x - 48, y: last.y + 86, hdg: 1.1, clothes: [200, 50, 40], legs: [38, 38, 44], pack: true, roam: { parks: [north, north], at: 0, pace: 0.3, goal: null, crossing: false, next: 1e9, seed: 90210 } };
    const mate = { id: "lost-2", x: last.x - 49, y: last.y + 85, hdg: 1.1, clothes: [50, 90, 170], legs: [38, 38, 44], hat: true, with: "lost-1", gap: 1.5, side: 0.7 };
    W.people.push(lead, mate);

    const mark = W.addMarker(last.x, last.y, "REPORT", "Last contact");
    GCS.app?.toggleLayer?.("markers", true);
    W.setAlertProfile?.("close");
    run = {
      kind: "lost-pair",
      child: lead.id,
      targets: [lead.id, mate.id],
      people: [lead.id, mate.id],
      areas: [],
      marks: [mark.id],
      best: 0,
      firstSeen: null,
      found: false,
      started: W.t,
      last,
      ago: 40,
      wrong: 0,
      fill: { looking: ["adult"], wanted: { top: ["red", "blue"] } },
      words: { found: "Both found", them: "them", wrong: "That was not them", still: "they are still out there", alert: "Missing pair found" },
    };
    const what = "Two adults, together. One in a red jacket with a pack, one in a blue jacket and a hat.";
    W.alert(null, "crit", "scenario-report", `Two people overdue · ${what} Last contact 40 min ago on the Range trail`, last);
    GCS.ui?.askConfirm?.({
      title: "Two people overdue",
      sub: `${what}\nLast radio contact 40 minutes ago on the Range trail, leaving it northward on foot. It is -18 °C.\nThe place is marked on the map. There are deer, a moose and smaller animals in these woods.`,
      actions: [
        { label: "Send search", kind: "yes", run: sendSearch },
        { label: "Plan it first", kind: "", run: planSearch },
        { label: "Later", kind: "", run: () => toast("The report is in the alert log. Start a survey when you are ready: Shift+S.", "warn") },
      ],
    });
    return run;
  }

  // The quick answer to a report: no area and no form. The aircraft the
  // form would have suggested go to the last contact and search outward
  // from it, looking for whoever the report described, and while they are
  // on their way the operator can say which way the people went. Getting
  // something flying in roughly the right direction comes first; saying
  // exactly where comes after, with the aircraft already working.
  function sendSearch() {
    if (!run?.last) return;
    const L = run.last;
    const me = GCS.state?.me;
    const usable = W.robots.filter((r) => r.kind !== "ptz" && r.mode !== "RTL" && r.battery > 25 && (!r.controller || r.controller === me) && !r.area);
    // As the crew form ranks them: thermal first on a search, then
    // battery, already flying, and how far it has to come.
    const score = (r) => r.battery - (r.alt > 0.2 ? 0 : 30) - Math.hypot(r.x - L.x, r.y - L.y) / 20;
    const robots = usable.sort((a, b) => !!b.thermal - !!a.thermal || score(b) - score(a)).slice(0, 3);
    if (!robots.length) return toast("No aircraft are free to send. Plan it first, and choose who to take off what.", "warn");
    const f = run.fill ?? { looking: ["child"], wanted: { top: ["red"], bottom: ["blue"], extras: ["pack"] } };
    const extras = f.wanted?.extras ?? [];
    const wanted = { top: f.wanted?.top ?? [], bottom: f.wanted?.bottom ?? [], pack: extras.includes("pack"), hat: extras.includes("hat") };
    const before = new Set(W.areas.map((a) => a.id));
    GCS.commands.execute(GCS.commands.get("area.survey"), { polygon: [[L.x - 20, L.y - 20], [L.x + 20, L.y - 20], [L.x, L.y + 20]], robots, crew: { find: robots.length, hold: 1 }, searching: f.looking, wanted, outward: { x: L.x, y: L.y } });
    const a = W.areas.find((x) => !before.has(x.id) && x.outward);
    if (!a) return;
    toast(`${robots.length} aircraft sent to search outward from the last contact`, "ok");
    GCS.app?.pickSteer?.(a);
  }

  // Choosing where, then the survey form with the description from the
  // report already filled in. The operator looks it
  // over, changes what they like, and starts it.
  function planSearch() {
    if (!run?.last) return;
    // A first search is painted on the map: a red wash over a small circle
    // with the place they were last seen in the middle of it. The operator
    // pulls its edge out, moves it by the dot in its middle, paints in
    // whatever else they have in mind and rubs out what they do not. (It
    // was the map shape the point was in, then a set of map shapes to click
    // on and off, then a circle as big as the time since the report
    // allowed; the first two did not have the report in the middle, and
    // the third had to be pulled in before it was any use.)
    const L = run.last;
    // Small to begin with: the operator pulls it out to what they mean,
    // which is quicker than pulling a big one in and says less than we know.
    const R = 100;
    const form = (polygon) => GCS.palette?.askRobots?.(GCS.commands.get("area.survey"), { polygon }, [], run.fill ?? { looking: ["child"], wanted: { top: ["red"], bottom: ["blue"], extras: ["pack"] } });
    if (GCS.app?.pickPaint) return GCS.app.pickPaint("Search area", form, { at: L, radius: R });
    const N = 24;
    form(Array.from({ length: N }, (_, n) => [L.x + Math.sin((n / N) * 2 * Math.PI) * R, L.y + Math.cos((n / N) * 2 * Math.PI) * R]));
  }

  function tick() {
    if (!run) return;
    if (run.kind === "wander-off") return tickWanderOff();
    if (run.kind === "submarine") return tickSubmarine();
    if (run.kind === "sensor-trip") return tickTrip();
    if (run.found) return;
    // The search is whatever the operator starts after the report: any
    // survey looking for somebody. It is theirs, and the scenario only
    // notes that it exists and flies it lower than a mapping survey would,
    // since the camera has to see under the canopy and not photograph it.
    for (const a of W.areas) {
      if (!a.searching || a.created < run.started || run.areas.includes(a.id)) continue;
      run.areas.push(a.id);
      a.alt = 42;
      if (!run.searchAt) {
        run.searchAt = W.t;
        // Selected, and the map left where it is: the operator has just
        // painted this area and is looking at it. (It used to fly to the
        // task's label, which sits on a corner of the shape.)
        GCS.app?.selectArea?.(a.id);
      }
    }
    const det = W.detections.find((d) => (run.targets ?? [run.child]).includes(d.person));
    if (!det) return;
    if (!run.firstSeen) {
      run.firstSeen = W.t;
      W.alert(W.robot(det.by), "warn", "child-contact", `Possible contact in the search area (${Math.round(det.conf * 100)}%) · not confirmed`, { x: det.x, y: det.y });
    }
    run.best = Math.max(run.best, det.conf);
  }

  // The asking, the confirming and the standing down belong to the ground
  // station now, not to this scenario: the sectors are surveys marked as
  // looking for somebody, which is a thing any search can be. What is left
  // here is the story around it.
  function onConfirmed(det, hold) {
    if (!run || !["lost-child", "lost-pair"].includes(run.kind) || run.found) return;
    const say = run.words ?? { found: "Child found", them: "her", wrong: "That was not her", still: "she is still out there", alert: "Child found" };
    // Yes was said to somebody else. It happens, it is the mistake the
    // description on the form is there to prevent, and the search has
    // already stood down on the strength of it.
    if (!(run.targets ?? [run.child]).includes(det.person)) {
      run.wrong++;
      if (!run.areas.includes(hold.id)) run.areas.push(hold.id);
      result(false, say.wrong, [`You confirmed ${W.describeLooks(det)}.`, `The search stood down, and ${say.still}.`], () => {
        const a = W.area(hold.id);
        if (a) W.removeArea(a);
        planSearch();
      });
      return;
    }
    run.found = true;
    hold.name = say.found;
    hold.crew = { find: 1, hold: 1 };
    if (!run.areas.includes(hold.id)) run.areas.push(hold.id);
    const by = W.robot(det.by);

    // The sector she was found in has already stood down; the rest of the
    // search goes with it.
    const sent = [];
    for (const id of run.areas) {
      const a = W.area(id);
      if (!a || a === hold) continue;
      run.passed = (run.passed ?? 0) + (a.passed ?? 0);
      for (const m of W.standDown(a, a.crew?.hold ?? 0)) sent.push(m);
      if (!a.robots.length) W.removeArea(a);
    }
    run.areas = run.areas.filter((id) => W.area(id));
    const back = sent.filter((m) => m.to).length;
    if (sent.length)
      W.alert(null, "info", "scenario-standdown", `Rest of the search stood down · ${sent.length} aircraft released${back ? `, ${back} back on their previous tasks` : ""}`, { x: det.x, y: det.y });
    W.alert(by, "crit", "child-found", `${say.alert} (${Math.round(det.conf * 100)}%) · ${by ? by.name : "GCS"} holding, ${Math.round((W.t - run.started) / 60)} min into the search`, { x: det.x, y: det.y });
    const passed = run.areas.map(W.area).filter(Boolean).reduce((n, a) => n + (a.passed ?? 0), 0) + (run.passed ?? 0);
    result(
      true,
      `${say.found} · ${clock(W.t - run.started)} from the report`,
      [
        run.searchAt ? `Search started ${clock(run.searchAt - run.started)} after the report, and found ${say.them} ${clock(W.t - run.searchAt)} later.` : null,
        `${by ? by.name : "An aircraft"} is following ${say.them}${sent.length ? `; ${sent.length} released${back ? `, ${back} back on their previous tasks` : ""}` : ""}.`,
        run.wrong ? `${run.wrong} wrong confirmation${run.wrong > 1 ? "s" : ""} on the way.` : "No wrong confirmations.",
      ],
      lostChild,
    );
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
  //
  // Cut down from the first version, which gave her the whole 270 m of
  // Cogswell Street and ran seven and a half minutes, four of them walking.
  // Nobody watches a demo that long. Every leg is now as short as it can be
  // and still read as what it is: about sixty metres of street, thirty with
  // the adult, a car a few steps away, and a drive of under 300 m. The whole
  // thing is inside three minutes.
  const WALK = 60;
  const AWAY = 30;
  const DRIVE = 280;
  const PACE = { child: 1.3, pair: 1.65 };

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
    // She starts at the edge of the grounds nearest the street she will
    // leave by, not in the middle: the walk across the playground was a
    // minute of nothing happening before the first thing did.
    const gate = at(leg.route, 0);
    const gd = Math.hypot(gate.x - PREMISES.x, gate.y - PREMISES.y) || 1;
    const edge = { x: PREMISES.x + ((gate.x - PREMISES.x) / gd) * (PREMISES.r - 16), y: PREMISES.y + ((gate.y - PREMISES.y) / gd) * (PREMISES.r - 16) };
    const child = { id: "walkaway-child", x: edge.x, y: edge.y, hdg: 0, wander: 0, child: true, clothes: [214, 69, 54], legs: [60, 70, 160], pack: true, face: "portraits/missing-child.png" };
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
    // Already overhead when the story starts. It used to fly out from the
    // pad, which was fine when nothing happened for a minute and is not now
    // that she leaves in twenty seconds: the card said overwatch was on the
    // grounds while it was still half a kilometre away.
    if (r) {
      r.x = PREMISES.x + 30;
      r.y = PREMISES.y;
      r.alt = 38;
      r.mode = "GUIDED";
      r.target = null;
    }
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
      edge,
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

  // A picture of it, or no question yet. A decision asked over a blank
  // frame is a guess; the next tick will have another go from wherever the
  // aircraft has got to.
  // And a decent one, when there is time: a pair of legs under a tree is
  // enough for the detector and not much to decide on. It waits up to
  // twelve seconds for nearly all of the figure, then takes what it has.
  function photo(det) {
    GCS.app?.snapshot?.(det);
    if (det.snapBlank) return false;
    run.photoSince = run.photoSince ?? {};
    const since = (run.photoSince[det.id] = run.photoSince[det.id] ?? W.t);
    return (det.snapView ?? 1) >= 0.85 || W.t - since > 12;
  }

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
    // Once they are in the car there is nobody on foot to move.
    const onFoot = !["in-car", "driving", "stopped", "done"].includes(run.phase);
    if (onFoot && (!child || !adult)) return;
    const route = run.leg.route;
    const head = bearing(route);

    if (run.phase === "onsite") {
      // On the grounds, going nowhere in particular, for long enough that
      // whoever is watching has settled into thinking nothing is happening.
      child.x = run.edge.x + Math.sin(W.t * 0.4) * 5;
      child.y = run.edge.y + Math.cos(W.t * 0.52) * 4;
      child.hdg = W.t * 0.4;
      if (W.t - run.t0 > 5) run.phase = "walking";
      return;
    }

    if (run.phase === "walking") {
      // Off the grounds on her own feet first. She used to be on the
      // playground one moment and seventy metres down the street the next,
      // and the first anybody was asked about it there was no picture.
      const start = at(route, 0);
      const toStart = Math.hypot(start.x - child.x, start.y - child.y);
      if (!run.onStreet && toStart > 1.5) {
        child.x += ((start.x - child.x) / toStart) * PACE.child * dt;
        child.y += ((start.y - child.y) / toStart) * PACE.child * dt;
        child.hdg = Math.atan2(start.x - child.x, start.y - child.y);
      } else {
        run.onStreet = true;
        run.s = Math.min(route.L - 26, run.s + PACE.child * dt);
        const q = at(route, run.s);
        place(child, q, Math.atan2(q.ux, q.uy));
      }
      const gone = Math.hypot(child.x - PREMISES.x, child.y - PREMISES.y);
      if (gone > PREMISES.r) {
        const seen = inView(run.child);
        say("left", "warn", `Child has left ${PREMISES.name}, walking ${compass(head)} on ${run.leg.name}`, { x: child.x, y: child.y }, seen);
        // The hand-off. The aircraft is over the grounds and she is walking
        // away from them, and whether anything follows her is a decision
        // with a person's name on it, not a threshold.
        if (seen && !run.askedFollow && !GCS.ui?.confirmOpen?.() && photo(seen)) {
          run.askedFollow = true;
          GCS.ui?.askConfirm?.({
            title: "Child leaving the grounds",
            sub: `${Math.round(gone)} m out, walking ${compass(head)} on ${run.leg.name}. Overwatch is on the grounds, not on her.\nNothing follows her unless you say so.`,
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
                  run.follower = r.id;
                  GCS.app?.selectArea?.(a.id, { fly: true });
                  decide(`follow the child with ${r.name}`, child);
                  toast(`${r.name} following. The grounds are no longer watched.`, "warn");
                },
              },
              { label: "Stay on the grounds", kind: "no", run: () => (decide("stay on the grounds, do not follow", child), toast("Overwatch held on the grounds.", "ok")) },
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
        if (W.t - run.metAt > 4) {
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
      const far = Math.min(path.L - 2, AWAY);
      run.aw = Math.min(far, run.aw + PACE.pair * dt);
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
      if (run.aw >= far - 0.5) {
        run.phase = "boarding";
        putCar(at(path, far));
      }
      return;
    }

    const car = W.traffic.find((c) => c.id === run.car);
    if (run.phase === "boarding" && car) {
      // The last few metres, to the car at the kerb.
      const dx = car.x - child.x;
      const dy = car.y - child.y;
      const d = Math.hypot(dx, dy);
      if (d > 2.4) {
        for (const [p, off] of [[child, 0], [adult, 1.4]]) {
          p.x += (dx / d) * PACE.pair * dt + (off ? 0 : 0);
          p.y += (dy / d) * PACE.pair * dt;
          p.hdg = Math.atan2(dx, dy);
        }
        return;
      }
      // In the car. They are no longer something a camera can see, which
      // is exactly how it would be: what is left to follow is a vehicle.
      const seenIn = inView(run.child);
      run.lastSeen = { x: child.x, y: child.y };
      for (const id of [run.child, run.adult]) {
        const i = W.people.findIndex((p) => p.id === id);
        if (i >= 0) W.people.splice(i, 1);
      }
      run.phase = "in-car";
      run.boardedAt = W.t;
      // Whatever was following her now has nobody to follow. It holds over
      // the spot rather than starting a widening search for someone who
      // has not gone missing: the operator is about to be asked.
      const cd = W.detections.find((x) => x.person === run.child);
      if (cd) {
        W.removeMark(cd);
        const fa = run.following && W.area(run.following);
        if (fa) fa.name = "Holding where she was last on foot";
      }
      if (seenIn) {
        run.sawBoarding = true;
        say("car", "crit", `Child and the adult have got into a vehicle on ${run.drive.name}`, { x: car.x, y: car.y }, seenIn);
      }
      return;
    }

    if ((run.phase === "in-car" || run.phase === "driving") && car) {
      const route = run.drive.route;
      if (run.phase === "in-car" && W.t - run.boardedAt > 4) {
        run.phase = "driving";
        run.ds = 0;
        run.dv = 0;
      }
      if (run.phase === "driving") {
        // Pulls away gently and slows for the end, like a car and not a
        // dot on a line.
        const left = route.L - 4 - run.ds;
        run.dv = Math.max(0, Math.min(run.dv + 1.6 * dt, 9, Math.sqrt(Math.max(0, 2 * 1.8 * left))));
        run.ds = Math.min(route.L - 4, run.ds + run.dv * dt);
        const q = at(route, run.ds);
        car.x = q.x;
        car.y = q.y;
        car.hdg = Math.atan2(q.ux, q.uy);
      }
      const carSeen = W.detections.find((x) => x.car === run.car && W.t - x.t < 5) ?? null;
      // Only what something has eyes on. If nobody watched them get in,
      // nobody is told they did.
      if (run.sawBoarding && carSeen && run.phase === "driving") {
        say("moving", "crit", `Vehicle moving off ${compass(bearing(route))} on ${run.drive.name} with the child inside`, { x: car.x, y: car.y }, carSeen);
      }
      // The second hand-off, and the one that matters most. An aircraft
      // that goes from a child on foot to tailing a car through town on its
      // own is the picture people are right to be afraid of. So it does
      // not. It holds where she was last seen and asks, and the answer goes
      // in the log with the operator's name on it.
      // Only when there is a follow to hand off. If the operator chose to
      // stay on the grounds and some other aircraft happens to see them get
      // in, that is an alert, which fires above, and not a question about a
      // follow that was never started.
      if (run.following && run.sawBoarding && carSeen && !run.askedCar && !GCS.ui?.confirmOpen?.() && photo(carSeen)) {
        run.askedCar = true;
        const fa = run.following && W.area(run.following);
        const fr = W.robot(run.follower);
        GCS.ui?.askConfirm?.({
          title: "She is in a vehicle now",
          sub: `Got in with the adult on ${run.drive.name}. ${fr ? fr.name : "The aircraft"} is holding where she was last on foot.\nFollowing a vehicle through town is your decision. It will not do it on its own.`,
          img: carSeen.snap,
          actions: [
            {
              label: "Follow the vehicle",
              kind: "yes",
              run: () => {
                if (fa) {
                  fa.kind = "follow";
                  fa.name = "Following the vehicle";
                  W.reshapeArea(fa, { type: "object", ref: carSeen.id });
                  GCS.app?.selectArea?.(fa.id, { fly: true });
                }
                run.onCar = true;
                decide(`follow the vehicle${fr ? ` with ${fr.name}` : ""}`, car);
              },
            },
            { label: "Hold here", kind: "", run: () => decide("hold at the place she was last seen, do not follow the vehicle", car) },
            { label: "End the follow", kind: "no", run: () => endFollow("ended the follow when she got into a vehicle", car) },
          ],
        });
      }
      if (run.phase === "driving" && run.ds >= route.L - 4.5) {
        run.phase = "stopped";
        run.stoppedAt = W.t;
      }
      return;
    }

    if (run.phase === "stopped" && car) {
      // The ways it ends without anybody on the car.
      if (!run.onCar && !run.result && !GCS.ui?.confirmOpen?.()) {
        if (!run.following) result(false, "She left in a vehicle and nothing followed", ["Overwatch stayed on the grounds. That was a decision, and it is in the log.", "Nobody knows where the vehicle went."], wanderOff);
        else if (run.askedCar) result(false, "The vehicle got away", ["The aircraft held where she was last on foot, and the car drove off.", "Nobody knows where it went."], wanderOff);
      }
      const carSeen = W.detections.find((x) => x.car === run.car && W.t - x.t < 5) ?? null;
      if (!carSeen || !run.onCar) return;
      say("stopped", "warn", `Vehicle has stopped on ${run.drive.name}, ${Math.round(run.drive.route.L)} m from where she got in`, { x: car.x, y: car.y }, carSeen);
      // And the end of it is a person's call as well: a follow that nobody
      // closes is a drone parked over somebody's car.
      if (!run.askedEnd && W.t - run.stoppedAt > 3 && !GCS.ui?.confirmOpen?.() && photo(carSeen)) {
        run.askedEnd = true;
        GCS.ui?.askConfirm?.({
          title: "Vehicle stopped",
          sub: `On ${run.drive.name}. This is where a ground team takes over.\nThe aircraft stays until you end the follow.`,
          img: carSeen.snap,
          actions: [
            { label: "End · hand to ground team", kind: "yes", run: () => endFollow("ended the follow and handed the location to the ground team", car) },
            { label: "Keep watching", kind: "", run: () => decide("keep the aircraft on the stopped vehicle", car) },
          ],
        });
      }
    }
  }

  // Every choice the operator makes, said back as a line in the alert log
  // with who made it. The aircraft did nothing here that is not on this
  // list, which is the point of the list.
  function decide(what, where) {
    const who = GCS.state?.me ?? "Operator";
    run.decisions = run.decisions ?? [];
    run.decisions.push({ t: W.t, who, what });
    W.alert(null, "info", `scenario-decision-${run.decisions.length}`, `${who} decided: ${what}`, where ? { x: where.x, y: where.y } : undefined);
  }

  function endFollow(what, where) {
    decide(what, where);
    const a = run.following && W.area(run.following);
    if (a) W.removeArea(a);
    run.following = null;
    run.phase = "done";
    const n = run.decisions.length;
    const who = run.decisions[0].who;
    const log = `${n} decision${n > 1 ? "s" : ""} in the log, each one ${who}'s. The aircraft is on its way back.`;
    if (run.onCar)
      result(true, `Handed to the ground team · ${clock(W.t - run.t0)}`, ["The vehicle was followed to where it stopped and the place passed on.", log], wanderOff);
    else result(false, "The vehicle was not followed", ["The follow ended when she got into the car, and nobody knows where it went.", log], wanderOff);
  }

  // The car they leave in: parked at the kerb where the walk ends, on the
  // street it will drive away down. It goes in with the traffic so it is
  // drawn and detected like any other car, and is moved from here.
  function putCar(from) {
    const near = (r) => Math.min(...r.pts.map((q) => Math.hypot(q[0] - from.x, q[1] - from.y)));
    // The nearest street with room to drive away down, so the walk to the
    // car is a few steps and not another block.
    const roads = W.roads
      .filter((r) => r.pts && r.pts.length > 1 && r.car && near(r) < 70)
      .map((r) => ({ r, m: measure(r.pts), d: near(r) }));
    const road = roads.filter((x) => x.m.L > 200).sort((a, b) => a.d - b.d)[0] ?? roads.sort((a, b) => b.m.L - a.m.L)[0];
    let route = null;
    let name = "the street";
    if (road) {
      let s0 = 0;
      let best = Infinity;
      for (let s = 0; s <= road.m.L; s += 4) {
        const q = at(road.m, s);
        const d = Math.hypot(q.x - from.x, q.y - from.y);
        if (d < best) (best = d), (s0 = s);
      }
      // Away from the grounds, whichever way that is along this street.
      const end = (s) => at(road.m, s);
      const far = (q) => Math.hypot(q.x - PREMISES.x, q.y - PREMISES.y);
      const forward = far(end(road.m.L)) > far(end(0));
      const pts = [];
      for (let k = 0; k <= DRIVE; k += 8) {
        const s = forward ? s0 + k : s0 - k;
        if (s < 0 || s > road.m.L) break;
        const q = at(road.m, s);
        const side = ((road.r.w ?? 8) / 4) * (forward ? 1 : -1);
        pts.push([q.x + q.uy * side, q.y - q.ux * side]);
      }
      if (pts.length > 6) {
        route = measure(pts);
        name = road.r.name || name;
      }
    }
    if (!route) route = measure([[from.x + 3, from.y], [from.x + 160, from.y + 40], [from.x + 320, from.y + 60]]);
    const q = at(route, 0);
    const car = { id: "V-scn", x: q.x, y: q.y, hdg: Math.atan2(q.ux, q.uy), moving: false, scripted: true };
    W.traffic.push(car);
    run.car = car.id;
    run.drive = { route, name };
  }

  // ---- An unannounced submarine in the harbour ---------------------------
  //
  // Nothing is reported and nobody is asked to look. A submarine comes up
  // the harbour on the surface while the harbour patrol is on its usual
  // run, and the patrol's camera picks it up. The ground station says what
  // it sees and what it does not know (no schedule, no AIS), and the
  // operator decides: track and report, look closer, or let it go.
  function submarine() {
    clear();
    if (W.snow) return toast("This scenario belongs to the harbour: switch back to the town world", "warn");
    // Down the harbour from the north-east, where the water is open, and
    // along the outside of the wharves: clear of every pier, and across
    // the patrol's line.
    const pts = [[935, 635], [918, 500], [900, 380], [888, 260], [896, 170], [912, 90], [925, 20], [932, -60]];
    const route = measure(pts);
    const q = at(route, 0);
    const boat = { id: "S-scn", x: q.x, y: q.y, hdg: Math.atan2(q.ux, q.uy), moving: false, scripted: true, vessel: true, what: "Vessel" };
    W.traffic.push(boat);
    run = { kind: "submarine", car: boat.id, route, s: 0, speed: 2.6, phase: "transit", started: W.t, lastT: W.t, people: [], areas: [], marks: [], held: 0, watched: 0 };
    toast("Scenario running: the harbour patrol is on its usual run", "ok");
    return run;
  }

  function subCard(det, again) {
    GCS.app?.snapshot?.(det);
    const by = W.robot(det.by);
    // Whoever on the harbour had it first: the aircraft HAWK-2 is flying
    // along the waterfront, the ferry watch, or the harbour camera.
    const job = by?.controller ? `${by.controller} flying the waterfront` : (by?.area && W.area(by.area)?.name) || (by?.kind === "ptz" ? "harbour camera" : "");
    const who = by ? `${by.name}${job ? ` · ${job}` : ""}` : "a camera";
    GCS.ui?.askConfirm?.({
      title: again ? "Unannounced vessel · closer look" : "Unannounced vessel · possible submarine",
      sub: `Low dark hull with a sail, about 60 m, making 5 knots south down the harbour.\nNot on the port schedule. No AIS.\nSeen by ${who}`,
      img: det.snap,
      actions: [
        { label: "Track and report", kind: "yes", run: () => subTrack(det, false) },
        ...(again ? [] : [{ label: "Closer look", kind: "", run: () => subTrack(det, true) }]),
        { label: "Dismiss", kind: "no", run: () => {
          W.alert(null, "info", `scenario-decide-${W.t}`, "OP-1 decided: dismiss the vessel", { x: det.x, y: det.y });
          run.phase = "dismissed";
          result(false, "Let go", ["An unannounced submarine went down the harbour and nobody was told.", "It was seen and put in front of you; the decision not to act was the operator's, and is in the log."], submarine);
        } },
      ],
    });
  }

  // Put the nearest aircraft on it, whatever it is doing: the one already
  // out over the harbour is seconds away, and a spare on the pad is a
  // kilometre off. (It used to prefer one with no task, and sent a spare
  // from the far side of the town.) It goes back to its own task when this
  // one ends. The only one it will not take is an aircraft somebody else
  // is flying by hand.
  function subTrack(det, look) {
    let a = W.areas.find((x) => x.kind === "follow" && x.geom.ref === det.id);
    if (!a) {
      const free = W.robots
        .filter((r) => r.kind !== "ptz" && r.controller == null && r.battery > 30)
        .sort((p, q) => Math.hypot(p.x - det.x, p.y - det.y) - Math.hypot(q.x - det.x, q.y - det.y))[0];
      a = W.addArea({ kind: "follow", geom: { type: "object", ref: det.id }, robots: free ? [free] : [], name: "Unannounced vessel" });
      a.alt = 70;
      run.areas.push(a.id);
      run.follower = free?.id ?? null;
      GCS.app?.selectArea?.(a.id, { fly: true });
    }
    const r = W.robot(run.follower);
    if (look) {
      if (r) r.circle = true;
      W.alert(null, "info", `scenario-decide-${W.t}`, `OP-1 decided: closer look at the vessel${r ? ` with ${r.name}` : ""}`, { x: det.x, y: det.y });
      run.phase = "looking";
      run.askAt = W.t + 25;
      return;
    }
    if (r) r.circle = false;
    W.alert(null, "info", `scenario-decide-${W.t}`, `OP-1 decided: track the vessel${r ? ` with ${r.name}` : ""} and report it`, { x: det.x, y: det.y });
    W.alert(r, "crit", "sub-report", "Reported: position, heading and photograph shared to TAK (mock)", { x: det.x, y: det.y });
    run.phase = "tracking";
    run.trackAt = W.t;
  }

  function tickSubmarine() {
    const dt = W.t - run.lastT;
    run.lastT = W.t;
    if (!(dt > 0)) return;
    const boat = W.traffic.find((c) => c.id === run.car);
    if (!boat) return;
    run.s = Math.min(run.route.L, run.s + run.speed * dt);
    const q = at(run.route, run.s);
    Object.assign(boat, { x: q.x, y: q.y, hdg: Math.atan2(q.ux, q.uy) });
    if (run.result) return;
    const det = W.detections.find((d) => d.car === run.car);
    const fresh = det && W.t - det.t < 4;
    if (run.phase === "transit" && fresh && det.conf > 0.5 && !GCS.ui?.confirmOpen?.()) {
      run.phase = "asked";
      run.seenAt = W.t;
      const by = W.robot(det.by);
      W.alert(by, "crit", "sub-seen", `Unannounced vessel in the harbour · possible submarine · not on the schedule, no AIS`, { x: det.x, y: det.y });
      return subCard(det, false);
    }
    if (run.phase === "looking" && W.t > run.askAt && fresh && !GCS.ui?.confirmOpen?.()) {
      run.phase = "asked";
      return subCard(det, true);
    }
    if (run.phase === "tracking") {
      run.watched += dt;
      if (fresh) run.held += dt;
      if (W.t - run.trackAt > 60 || run.s >= run.route.L) {
        const share = run.held / Math.max(1, run.watched);
        const r = W.robot(run.follower);
        return result(share > 0.7, share > 0.7 ? "Contact held and reported" : "Reported, but the contact was lost", [
          `Picked up ${clock(run.seenAt - run.started)} after it entered the harbour.`,
          `${r ? r.name : "No aircraft"} kept it in view ${Math.round(share * 100)}% of the time since.`,
          "Every decision was the operator's, and each is in the log.",
        ], submarine);
      }
    }
    if (run.phase === "transit" && run.s >= run.route.L) {
      run.phase = "missed";
      result(false, "It went through unseen", ["A submarine ran the length of the harbour on the surface and no camera picked it up."], submarine);
    }
  }

  // ---- Sensors on the trail ------------------------------------------------------
  //
  // Ground sensors are cheap, never sleep and know almost nothing: that
  // something heavy moved near them, and roughly what kind of moving it was.
  // An aircraft is the opposite. So a trip is not an alarm for the operator
  // to work out, it is a cue for an aircraft to go and look, and the
  // operator hears about it when there is a picture to decide on.
  //
  // Three trips, in the order a night on a range would give them:
  //  - the ground team walks past one. TAK says who that was, and nothing
  //    is sent and nobody is asked;
  //  - a moose comes out of the woods past another. An aircraft goes by
  //    itself, and the operator gets a photo of a moose and one button;
  //  - two people come up the trail from the far end past two more. The
  //    first trip sends an aircraft; the second, further along, says which
  //    way they are going and how fast, and the look leans that way. The
  //    operator gets a photo of two people and a decision that is theirs.
  //
  // Assumptions, since Spiri does not make these sensors: each reports a
  // trip with a kind of movement and nothing about direction; they arrive
  // over the same network as everything else; and the standing order "a
  // trip nobody can account for sends the nearest free aircraft" was given
  // beforehand. All mock.
  const TRIP_RANGE = 30; // metres within which something heavy sets one off
  const LOOK_R = 160; // how far out an aircraft looks round a trip
  function tripwire() {
    clear();
    if (!W.snow) return toast("This scenario belongs to the snow world: add ?world=snow to the address", "warn");
    const S = (id, kind, x, y, where) => ({ id, kind, x, y, where, range: TRIP_RANGE, state: "armed", t: null, rearmAt: 0 });
    W.sensors.length = 0;
    W.sensors.push(
      // Laid as a unit would lay them: an inner ring a couple of hundred
      // metres out on each way in, and strings further out on the trail,
      // where two in a row give a direction.
      S("GS-1", "seismic", 155, -95, "trail, east of camp"),
      S("GS-2", "seismic", -120, 90, "trail, west of camp"),
      S("GS-3", "seismic", 45, 235, "edge of Creek woods, north of camp"),
      S("GS-4", "seismic", 620, -337, "trail east, outer string"),
      S("GS-5", "acoustic", 590, -307, "trail east, outer string"),
      S("GS-6", "seismic", -700, 330, "trail west, outer"),
      S("GS-7", "seismic", 130, -330, "open ground south of camp"),
    );
    // The moose, taken off its wandering and walked out of the woods past
    // GS-3. It gets its wandering back when the scenario is cleared.
    const moose = W.people.find((p) => p.id === "moose-1");
    const was = moose && { roam: moose.roam, x: moose.x, y: moose.y };
    if (moose) Object.assign(moose, { roam: null, wander: 0, x: 57, y: 283, hdg: Math.PI });
    run = {
      kind: "sensor-trip",
      people: [],
      areas: [],
      marks: [],
      said: {},
      started: W.t,
      t0: W.t,
      lastT: W.t,
      phase: "quiet",
      looks: [],
      mooseRoute: measure([[57, 283], [48, 236], [40, 150], [60, 60]]),
      mooseS: 0,
      undo: () => {
        W.sensors.length = 0;
        if (moose && was) Object.assign(moose, was);
      },
    };
    GCS.app?.toggleLayer?.("markers", true);
    W.setAlertProfile?.("close");
    W.alert(null, "info", "scenario-trip-armed", "Seven ground sensors armed on the ways in to camp · standing order: a trip nobody can account for sends the nearest free aircraft to look", { x: 170, y: -104 });
    toast("Scenario running: seven ground sensors are armed. Nothing to do until one trips.", "ok");
    return run;
  }

  // The nearest aircraft with nothing to do goes and looks outward from
  // the sensor. Nobody is asked: looking costs a few minutes of battery
  // and can be called off, and a sensor that waits for a click is no
  // better than a guard who has to be woken first.
  function sendLook(s, heard) {
    const r = W.robots
      .filter((x) => x.kind !== "ptz" && x.controller == null && !x.area && x.mode !== "RTL" && x.battery > 30)
      // A Tau first: it carries thermal, and a look is at something nobody
      // has seen yet.
      .sort((p, q) => !!q.thermal - !!p.thermal || Math.hypot(p.x - s.x, p.y - s.y) - Math.hypot(q.x - s.x, q.y - s.y))[0];
    if (!r) {
      W.alert(null, "crit", `scenario-trip-none-${s.id}`, `${s.id} tripped · ${heard} · no aircraft free to look`, { x: s.x, y: s.y });
      return null;
    }
    const before = new Set(W.areas.map((a) => a.id));
    GCS.commands.execute(GCS.commands.get("area.survey"), {
      polygon: [[s.x - 20, s.y - 20], [s.x + 20, s.y - 20], [s.x, s.y + 20]],
      robots: [r],
      crew: { find: 1, hold: 1 },
      searching: ["adult", "animal"],
      wanted: { top: [], bottom: [], pack: false, hat: false },
      outward: { x: s.x, y: s.y, R: LOOK_R },
    });
    const a = W.areas.find((x) => !before.has(x.id) && x.outward);
    if (!a) return null;
    a.name = `Look · ${s.id}`;
    a.cue = s.id;
    a.alt = 42;
    run.areas.push(a.id);
    const look = { sensor: s.id, area: a.id, robot: r.id, t: W.t, from: { x: s.x, y: s.y } };
    run.looks.push(look);
    W.alert(r, "warn", `scenario-trip-${s.id}-${Math.round(W.t)}`, `${s.id} tripped (${s.where}) · ${heard} · ${r.name} sent to look`, { x: s.x, y: s.y });
    return look;
  }

  function endLook(look) {
    const a = W.area(look.area);
    if (a) W.removeArea(a);
    look.done = true;
  }

  function tripped(s, m) {
    s.state = "tripped";
    s.t = W.t;
    // The ground team is on TAK: a trip with one of them standing on it
    // is them. Said once, quietly, and nothing is sent.
    if (m.tak) {
      s.state = "friendly";
      s.who = m.tak.id;
      W.alert(null, "info", `scenario-trip-blue-${s.id}-${Math.round(W.t)}`, `${s.id} tripped · ${m.tak.id} is ${Math.round(m.d)} m from it · the ground team, no response`, { x: s.x, y: s.y });
      run.blue = (run.blue ?? 0) + 1;
      return;
    }
    const heard = m.p.dog ? "something heavy, slow" : s.kind === "acoustic" ? "voices, moving" : "footfalls, more than one, quick";
    // Somebody an aircraft is already following is accounted for too.
    const fol = run.following && W.area(run.following);
    const known = fol && W.detections.find((d) => d.id === fol.geom.ref);
    if (run.following && m.p && run.people.includes(m.p.id) && !(known && Math.hypot(known.x - s.x, known.y - s.y) < 70)) {
      // One of the two, after they split: said, and no new aircraft on a
      // new errand.
      s.state = "friendly";
      s.who = "one of the two";
      W.alert(null, "warn", `scenario-trip-pair-${s.id}-${Math.round(W.t)}`, `${s.id} tripped (${s.where}) · ${heard} · most likely one of the two`, { x: s.x, y: s.y });
      return;
    }
    if (known && Math.hypot(known.x - s.x, known.y - s.y) < 70) {
      s.state = "friendly";
      s.who = "followed";
      W.alert(null, "info", `scenario-trip-known-${s.id}-${Math.round(W.t)}`, `${s.id} tripped · the people ${W.robot(run.follower)?.name ?? "an aircraft"} is following · no response`, { x: s.x, y: s.y });
      return;
    }
    // A second trip while an aircraft is already out for one near by is
    // the same thing further along: a direction and a speed, which is the
    // one thing a single sensor cannot give.
    const open = run.looks.find((k) => !k.done && !k.asked && k.sensor !== s.id && W.t - k.t < 120 && Math.hypot(k.from.x - s.x, k.from.y - s.y) < 260);
    if (open) {
      const a = W.area(open.area);
      const dx = s.x - open.from.x;
      const dy = s.y - open.from.y;
      const sp = Math.hypot(dx, dy) / Math.max(1, W.t - open.t);
      open.track = { dir: { x: dx, y: dy }, speed: sp };
      if (a) W.steerOutward(a, { dir: { x: dx, y: dy }, at: { x: s.x, y: s.y } });
      const way = COMPASS[Math.round(((Math.atan2(dx, dy) * 180) / Math.PI + 360) / 45) % 8];
      W.alert(W.robot(open.robot), "warn", `scenario-trip-track-${s.id}`, `${s.id} tripped too, ${Math.round(W.t - open.t)} s after ${open.sensor} · ${heard} · going ${way} at about ${Math.round(sp * 3.6)} km/h · the look moves on and leans that way`, { x: s.x, y: s.y });
      open.way = way;
      return;
    }
    sendLook(s, heard);
  }

  function tripCard(look, det, animal) {
    look.asked = true;
    look.seenAt = W.t;
    const r = W.robot(look.robot);
    const took = Math.round(W.t - look.t);
    const post = Math.round(Math.hypot(det.x - W.home.x, det.y - W.home.y) / 10) * 10;
    if (animal) {
      run.mooseTook = took;
      return GCS.ui?.askConfirm?.({
        title: `${look.sensor} trip · a large animal`,
        sub: `A large animal by the sensor at the ${W.sensors.find((s) => s.id === look.sensor)?.where}, moving slowly.
${r?.name ?? "The aircraft"} had this picture ${took} s after the trip.`,
        img: det.snap,
        actions: [
          { label: "Animal · stand down", kind: "yes", run: () => {
            decide(`the ${look.sensor} trip was an animal; ${r?.name ?? "the aircraft"} stood down and ${look.sensor} is quiet for 5 minutes`, det);
            endLook(look);
            // Told what it was, the sensor stops reporting it: the moose
            // is going to stand about by it for a while yet.
            const sn = W.sensors.find((x) => x.id === look.sensor);
            if (sn) Object.assign(sn, { state: "quiet", quietUntil: W.t + 300 });
            run.phase = "between";
            run.nextAt = W.t + 8;
          } },
          { label: "Keep looking", kind: "", run: () => {
            decide(`keep looking round ${look.sensor}`, det);
            look.asked = false;
            look.againAt = W.t + 25;
          } },
        ],
      });
    }
    run.pairTook = took;
    const n = W.detections.filter((d) => run.people.includes(d.person) && W.t - d.t < 6).length;
    const tr = look.track;
    GCS.ui?.askConfirm?.({
      title: `${look.sensor} trip · ${n > 1 ? "two people" : "somebody"} on the trail`,
      sub: `${n > 1 ? "Two people" : "At least one person"} on foot on the Range trail, ${post} m from the command post${tr ? `, going ${look.way} at about ${Math.round(tr.speed * 3.6)} km/h` : ""}.
Not the ground team: SAR-1 and SAR-2 are both on TAK, elsewhere.
${r?.name ?? "The aircraft"} had this picture ${took} s after the first trip.`,
      img: det.snap,
      actions: [
        { label: "Follow and report", kind: "yes", run: () => {
          decide(`follow the people on the trail${r ? ` with ${r.name}` : ""} and report them`, det);
          endLook(look);
          const a = W.addArea({ kind: "follow", geom: { type: "object", ref: det.id }, robots: r ? [r] : [], name: "Unknown people on the trail" });
          a.alt = 60;
          run.areas.push(a.id);
          run.following = a.id;
          run.follower = r?.id ?? null;
          GCS.app?.selectArea?.(a.id);
          W.alert(r, "crit", "scenario-trip-report", "Reported: position, heading and photograph shared to TAK (mock)", { x: det.x, y: det.y });
          run.phase = "tracking";
          run.trackAt = W.t;
          run.held = 0;
          run.watched = 0;
          // Whoever the picture was of is the one being followed.
          run.p1 = det.person;
          run.p2 = run.people.find((id) => id !== det.person);
        } },
        { label: "Ours · stand down", kind: "no", run: () => {
          decide("the people on the trail are ours; stood down", det);
          endLook(look);
          run.phase = "done";
          result(false, "Let go", ["Two people nobody had on TAK walked up the trail toward the command post, and the look was called off.", "They were found and put in front of you; the decision was the operator's, and is in the log."], tripwire);
        } },
      ],
    });
  }

  function tickTrip() {
    const dt = W.t - run.lastT;
    run.lastT = W.t;
    if (!(dt > 0) || run.result) return;
    // The moose walks out past GS-3 and on, slowly.
    const moose = W.people.find((p) => p.id === "moose-1");
    if (moose && run.mooseS < run.mooseRoute.L) {
      run.mooseS = Math.min(run.mooseRoute.L, run.mooseS + 0.8 * dt);
      const q = at(run.mooseRoute, run.mooseS);
      place(moose, q, Math.atan2(q.ux, q.uy));
    }
    // The two on the trail, once the first trip has been dealt with: from
    // the far end, toward the command post, at a quick walk.
    if (run.phase === "between" && W.t > run.nextAt) {
      const route = measure([[658, -380], [470, -180], [250, -150], [60, -40]]);
      const q = at(route, 0);
      const hdg = Math.atan2(q.ux, q.uy);
      const lead = { id: "trail-1", x: q.x, y: q.y, hdg, clothes: [74, 84, 66], legs: [46, 46, 50], pack: true, wander: 0 };
      const mate = { id: "trail-2", x: q.x - 1, y: q.y - 1, hdg, clothes: [92, 92, 96], legs: [40, 40, 46], hat: true, with: "trail-1", gap: 2.2, side: 0.8 };
      W.people.push(lead, mate);
      run.people = [lead.id, mate.id];
      run.pairRoute = route;
      run.pairS = 0;
      run.phase = "approach";
    }
    const lead = W.people.find((p) => p.id === "trail-1");
    if (lead && run.pairRoute) {
      run.pairS = Math.min(run.pairRoute.L, run.pairS + 2.1 * dt);
      const q = at(run.pairRoute, run.pairS);
      place(lead, q, Math.atan2(q.ux, q.uy));
    }

    // What sets a sensor off: a person, or an animal the size of a moose.
    // A deer or a hare is under what these are set to notice.
    for (const s of W.sensors) {
      let m = null;
      for (const p of W.tak) {
        const d = Math.hypot(p.x - s.x, p.y - s.y);
        if (d < s.range && (!m || d < m.d)) m = { tak: p, d };
      }
      if (!m) for (const p of W.people) {
        if (p.dog && !((p.size ?? 1) >= 2.2)) continue;
        const d = Math.hypot(p.x - s.x, p.y - s.y);
        if (d < s.range && (!m || d < m.d)) m = { p, d };
      }
      // One trip for one thing going past: it arms again once nothing
      // has been near it for twenty seconds. (On a timer it tripped again
      // for the same moose, still standing there a minute later.)
      if (m) s.lastNear = W.t;
      if (s.state === "quiet") {
        if (W.t > s.quietUntil) s.state = "armed";
        continue;
      }
      if (s.state !== "armed") {
        if (!m && W.t - (s.lastNear ?? -1e9) > 20) s.state = "armed";
        continue;
      }
      if (m) tripped(s, m);
    }

    // An aircraft out looking, and what it has found.
    for (const look of run.looks) {
      if (look.done || look.asked || GCS.ui?.confirmOpen?.()) continue;
      if (look.againAt && W.t < look.againAt) continue;
      const det = W.detections.find((d) => d.by === look.robot && W.t - d.t < 4 && d.conf > 0.5 && ((d.animal && d.big) || run.people.includes(d.person)));
      if (det) {
        // A moment for the second of two to be made out, so the question
        // says how many.
        look.firstAt = look.firstAt ?? W.t;
        const both = det.animal || W.detections.filter((d) => run.people.includes(d.person) && W.t - d.t < 6).length > 1;
        if ((both || W.t - look.firstAt > 5) && photo(det)) tripCard(look, det, !!det.animal);
        continue;
      }
      // Looked, and nothing: say so and go home. Whatever tripped it has
      // gone, or was never anything.
      if (W.t - look.t > 150) {
        W.alert(W.robot(look.robot), "info", `scenario-trip-nothing-${look.sensor}`, `${look.sensor}: nothing seen in ${Math.round(W.t - look.t)} s of looking · ${W.robot(look.robot)?.name ?? "the aircraft"} is coming back`, look.from);
        endLook(look);
        if (run.phase === "quiet") {
          run.phase = "between";
          run.nextAt = W.t + 8;
        } else if (run.phase === "approach") {
          run.phase = "done";
          result(false, "Not found", ["Two sensors tripped on the trail and the aircraft that went to look found nobody."], tripwire);
        }
      }
    }

    // How long the one being followed has been in view.
    if (run.trackAt != null && run.phase !== "done") {
      run.watched += dt;
      if (W.detections.some((d) => d.person === run.p1 && W.t - d.t < 4)) run.held += dt;
    }
    const P = (id) => W.people.find((p) => p.id === id);
    const run2 = (p, key, speed) => {
      const rt = run[key];
      if (!p || !rt) return;
      run[key + "S"] = Math.min(rt.L, (run[key + "S"] ?? 0) + speed * dt);
      const q = at(rt, run[key + "S"]);
      if (run[key + "S"] < rt.L) place(p, q, Math.atan2(q.ux, q.uy));
    };

    // One of them slips away. The aircraft is on the one whose picture it
    // took, and stays on them as they keep walking; the other steps off
    // the trail into the trees and goes, and for most of a minute nobody
    // notices. The head start is what makes it a search: by the time it is
    // noticed they could be anywhere within a couple of hundred metres.
    const HEAD = 45;
    if (run.phase === "tracking" && W.t - run.trackAt > 15) {
      const a = P(run.p1);
      const b = P(run.p2);
      if (a && b) {
        run.pairRoute = null;
        for (const k of ["with", "gap", "side"]) (delete a[k], delete b[k]);
        a.wander = b.wander = 0;
        run.split = { x: b.x, y: b.y };
        // The one being followed carries on up the trail.
        run.r1 = measure([[a.x, a.y], [470, -180], [250, -150], [60, -40]]);
        // The other: off to the south-west, deep into Burn woods, and stop.
        const far = (q) => Math.hypot(q.x - b.x, q.y - b.y);
        const tree = W.trees.filter((q) => far(q) > 120 && far(q) < 170 && q.y < b.y - 20 && q.x < b.x - 40).sort((p, q) => q.r - p.r)[0] ?? { x: b.x - 110, y: b.y - 70, r: 0 };
        run.hide = { x: tree.x + tree.r * 0.3, y: tree.y + tree.r * 0.3 };
        run.r2 = measure([[b.x, b.y], [run.hide.x, run.hide.y]]);
        run.phase = "slipped";
        run.slipAt = W.t;
      }
    }
    if (run.phase === "slipped" && W.t - run.slipAt > HEAD && !GCS.ui?.confirmOpen?.()) {
      run.phase = "split";
      run.splitAt = W.t;
      const tau = W.robot(run.follower);
      const free = W.robots.filter((x) => x.kind !== "ptz" && !x.area && x.controller == null && x.id !== run.follower && x.battery > 30);
      const reach = Math.round((HEAD * 3.4) / 10) * 10;
      W.alert(tau, "warn", "scenario-trip-split", `Only one of the two in view for the last ${HEAD} s · the other was last seen on the trail in Burn woods`, run.split);
      GCS.ui?.askConfirm?.({
        title: "Only one of them now",
        sub: `${tau?.name ?? "The aircraft"} is still with one person, walking up the trail.
The other was last seen ${HEAD} s ago where the trail runs through Burn woods. On foot that is up to ${reach} m away by now, in any direction.
${free.length ? `${free.length} Tau ${free.length > 1 ? "are" : "is"} free.` : "No aircraft are free."} More can be added to a search at any time from its card.`,
        actions: [
          { label: free.length ? `Send ${Math.min(3, free.length)} Tau to search` : "Nothing free to send", kind: "yes", run: () => {
            const go = free.slice(0, 3);
            if (!go.length) return;
            decide(`send ${go.length} Tau to search outward from where the second person was last seen`, run.split);
            const before = new Set(W.areas.map((x) => x.id));
            GCS.commands.execute(GCS.commands.get("area.survey"), {
              polygon: [[run.split.x - 20, run.split.y - 20], [run.split.x + 20, run.split.y - 20], [run.split.x, run.split.y + 20]],
              robots: go,
              crew: { find: go.length, hold: 1 },
              searching: ["adult"],
              wanted: { top: [], bottom: [], pack: false, hat: false },
              // All round from where they were last seen: nobody saw
              // which way they went. Shift+D says so if somebody did.
              outward: { x: run.split.x, y: run.split.y, R: 260 },
            });
            const s2 = W.areas.find((x) => !before.has(x.id) && x.outward);
            if (s2) {
              s2.name = "Search · the one who slipped away";
              s2.cue = "split";
              s2.alt = 42;
              run.areas.push(s2.id);
              run.search2 = s2.id;
              GCS.app?.selectArea?.(s2.id);
            }
          } },
          { label: "I'll send them myself", kind: "", run: () => decide("no aircraft sent by the card; the operator is sending their own", run.split) },
        ],
      });
    }
    if (["slipped", "split", "both"].includes(run.phase)) {
      run2(P(run.p1), "r1", 2.1);
      run2(P(run.p2), "r2", 3.4);
    }
    if (run.phase === "split" && !GCS.ui?.confirmOpen?.()) {
      const follower = W.robot(run.follower);
      // Already being followed by something (the operator did it by hand,
      // or answered the ordinary question): that is the other one found.
      const byHand = W.areas.find((x) => x.kind === "follow" && x.id !== run.following && W.detections.find((d) => d.id === x.geom?.ref)?.person === run.p2);
      const det = W.detections.find((d) => d.person === run.p2 && d.by !== follower?.id && W.t - d.t < 4 && d.conf > 0.5 && W.t - run.splitAt > 8);
      const found = (r, d) => {
        run.otherTook = Math.round(W.t - run.splitAt);
        run.otherBy = r?.id ?? null;
        run.phase = "both";
        run.bothAt = W.t;
      };
      if (byHand) found(W.robot(byHand.robots[0]), null);
      else if (det && photo(det)) {
        const r = W.robot(det.by);
        const took = Math.round(W.t - run.splitAt);
        GCS.ui?.askConfirm?.({
          title: "The other one · found",
          sub: `One person in Burn woods, ${Math.round(Math.hypot((P(run.p2)?.x ?? det.x) - run.split.x, (P(run.p2)?.y ?? det.y) - run.split.y) / 10) * 10} m from where they were last seen, keeping still by a tree.
${r?.name ?? "An aircraft"} had this picture ${took} s after the search was sent.`,
          img: det.snap,
          actions: [
            { label: `Follow with ${r?.name?.replace(/^sim\//, "") ?? "it"}`, kind: "yes", run: () => {
              decide(`follow the second person with ${r?.name ?? "the aircraft"}; the rest of the search stood down`, det);
              const s2 = W.area(run.search2) ?? W.area(r?.area);
              if (s2 && s2.kind === "survey") W.removeArea(s2);
              const a = W.addArea({ kind: "follow", geom: { type: "object", ref: det.id }, robots: r ? [r] : [], name: "The one who slipped away" });
              a.alt = 50;
              run.areas.push(a.id);
              found(r, det);
            } },
            { label: "Keep searching", kind: "", run: () => {
              decide("keep searching after a sighting of the second person", det);
              run.splitAt = W.t - 8;
            } },
          ],
        });
      } else if (W.t - run.splitAt > 300) {
        run.phase = "done";
        const share = run.held / Math.max(1, run.watched);
        result(false, "One followed, one lost", [
          `The two on the trail: a picture ${run.pairTook} s after the first trip. Then one slipped away.`,
          `${follower ? follower.name : "The aircraft"} kept the first in view ${Math.round(share * 100)}% of the time.`,
          "The second went off into Burn woods and nothing found them in five minutes.",
        ], tripwire);
      }
    }
    if (run.phase === "both" && W.t - run.bothAt > 40) {
      const share = run.held / Math.max(1, run.watched);
      const r = W.robot(run.follower);
      const r2 = W.robot(run.otherBy);
      run.phase = "done";
      result(share > 0.5, share > 0.5 ? "Both followed and reported" : "Both found, the first one lost for a time", [
        run.blue ? `The ground team walked past a sensor ${run.blue} time${run.blue > 1 ? "s" : ""}: matched on TAK, nothing sent, nobody asked.` : "",
        run.mooseTook != null ? `The moose: a picture ${run.mooseTook} s after the trip, and one click to stand down.` : "The first trip was looked at and nothing was found.",
        `The two on the trail: a picture ${run.pairTook} s after the first trip.`,
        `One slipped away. ${r ? r.name : "The first aircraft"} stayed with the other and kept them in view ${Math.round(share * 100)}% of the time, trees included.`,
        `The one who slipped away had a ${HEAD} s head start and was found ${run.otherTook} s after the search was sent${r2 ? `, by ${r2.name}` : ""}.`,
        `${run.decisions.length} decision${run.decisions.length > 1 ? "s" : ""} in the log, each one the operator's.`,
      ], tripwire);
    }
  }

  const ALL = { "lost-child": lostChild, "wander-off": wanderOff, "lost-pair": lostPair, submarine, "sensor-trip": tripwire };

  // The picture a search has to go on, while there is a report open.
  const reference = () => (run?.kind === "lost-child" && !run.found ? { img: PORTRAIT, label: "From the report" } : null);

  GCS.scenarios = { reference, lostChild, lostPair, submarine, tripwire, wanderOff, clear, tick, state: () => run, start: (id) => ALL[id]?.(), onConfirmed, ALL, wood };

  // ?scenario=lost-child opens straight into it, so a link is the whole
  // setup: nothing to find in a menu with someone watching over your
  // shoulder. Waits for the app to have built its map and panels.
  const wanted = new URLSearchParams(location.search).get("scenario");
  if (wanted && ALL[wanted]) setTimeout(() => ALL[wanted](), 1200);
})();
