// The command registry. Every action in the GCS is a command; keyboard keys,
// controller buttons, the palette, right-click menus, the hint bar and the
// controls sheet are all views onto this one list. Adding a behaviour means
// adding a command here and nothing else.
//
// A command is:
//
//   {
//     id, group, icon,
//     title: string | (args) => string,   // args may be partly filled
//     desc,                               // one line under the title
//     modes: ["overview", "remote"],      // where it exists at all
//     when(state),                        // optional: exists right now (bindings too)
//     needs: [...],                       // arguments, resolved in this order:
//        "op"       a task   (scope, the selected one, or asked)
//        "robot"    one robot         (scope, the selected/remoted one, or asked)
//        "robots"   a group of robots (scope, the group, or asked, multi-select)
//        "point"    a map point       (scope, the reticle in remote, or picked)
//        "line"     a polyline        (drawn on the map)
//        "polygon"  an area           (drawn on the map)
//        "target"   something that moves (under the point, or asked)
//        "mark"     a marker or detection (scope, the selected one, or asked)
//     markFilter(mark),                   // which marks it can take
//     shapeFirst: true,                   // with no group, draw before choosing robots
//     allowNone: true,                    // may be created with no robots (staffed later)
//     robotFilter(robot, state),          // which robots it can take
//     askRobot: true,                     // always ask, never default to the selection
//     pointFrom: "reticle",               // in remote, the point is where the camera looks
//     available(state),                   // true, or why it can't run at all (checked
//                                         //   before asking for anything: a missing package)
//     check(state, args),                 // true, or why it can't run right now
//     confirm: "text",                    // ask first (fleet-wide, destructive)
//     keys / pad: [...] | { overview: [...], remote: [...] },
//     hint: { overview: n, remote: n },   // in the hint bar, low n first
//     quiet: true,                        // in the palette only once something is typed
//     hidden: true,                       // never in the palette (input plumbing)
//     run(args),                          // may return a line to toast
//   }
//
// Disabled commands stay in the palette with the reason, rather than
// vanishing, so an operator learns *why* ("cam-town is a fixed camera").

(function () {
  const W = GCS.world;
  const list = [];
  const byId = new Map();
  const S = () => GCS.state;
  const app = () => GCS.app;

  const define = (c) => {
    c.modes ??= ["overview", "remote"];
    list.push(c);
    byId.set(c.id, c);
  };

  const binds = (spec, mode) => (!spec ? [] : Array.isArray(spec) ? spec : spec[mode] ?? []);
  const name = (args) => args?.robot?.name ?? "robot";
  const me = () => S().me;
  const names = (rs) => (rs.length > 3 ? `${rs.length} robots` : rs.map((r) => r.name).join(", "));

  // Shared checks.
  // The robot whose camera you're watching: the one you're in, or the peek.
  const watched = () => W.robot(S().possessed ?? S().peek);
  const canCommand = (r) => (!r.controller || r.controller === me() ? true : `${r.controller} has control of ${r.name}`);
  const mobile = (r) => (W.mobile(r) ? true : `${r.name} is a fixed camera`);
  const flying = (r) => (r.alt > 0.2 ? true : `${r.name} is on the ground`);
  const all = (...checks) => {
    for (const c of checks) if (c !== true) return c;
    return true;
  };
  // A command that puts the robot you're flying back under autopilot also
  // hands the sticks back: you return to the fleet view.
  const autopilot = (r) => {
    if (S().possessed === r.id) app().exitRemote({ keepMode: true });
    r.controller = null;
  };
  // Telling a robot directly what to do takes it off its task.
  const detach = (r) => {
    if (!r.area) return "";
    const a = r.area;
    W.unassign(r, true);
    return ` (left ${a})`;
  };

  // ---- General -------------------------------------------------------------

  define({
    id: "palette.open",
    group: "General",
    icon: "⌘",
    title: "Command palette",
    keys: ["Ctrl+K", "/"],
    pad: ["Menu"],
    hint: { overview: 90, remote: 90 },
    hidden: true,
    run: () => GCS.palette.open(),
  });
  define({
    id: "palette.context",
    group: "General",
    icon: "☰",
    title: () => {
      const s = S();
      if (s.mode === "overview" && s.selectedArea) return `Actions for ${s.selectedArea}`;
      if (s.mode === "overview" && s.selectedTarget) return `Actions for ${W.trackableName(s.selectedTarget)}`;
      const r = app().defaultRobot();
      return r ? `Actions for ${r.name}` : "Actions…";
    },
    desc: "The palette, scoped to what's selected",
    keys: ["."],
    pad: ["X"],
    hint: { overview: 20, remote: 80 },
    hidden: true,
    run: () => {
      const s = S();
      if (s.mode === "overview" && s.selectedArea) return GCS.palette.open({ scope: { op: W.area(s.selectedArea) } });
      const ts = s.mode === "overview" && s.selectedTarget && app().targetScope(s.selectedTarget);
      if (ts) return GCS.palette.open({ scope: ts });
      const r = app().defaultRobot();
      GCS.palette.open(r ? { scope: { robot: r } } : {});
    },
  });
  define({
    id: "help.controls",
    group: "General",
    icon: "?",
    title: "Show controls",
    desc: "Every binding, for keyboard & mouse and controller",
    keys: ["?", "F1"],
    run: () => GCS.ui.showHelp(),
  });
  define({
    id: "input.preview",
    group: "General",
    icon: "🎮",
    title: () => (S().modality === "pad" ? "Show keyboard hints" : "Show controller hints"),
    desc: "Which input's glyphs are shown (normally follows the last device used)",
    run: () => {
      S().modality = S().modality === "pad" ? "kbm" : "pad";
      GCS.emit("modality");
    },
  });

  // ---- Selection & groups ------------------------------------------------------

  define({
    id: "robot.next",
    group: "Fleet",
    icon: "→",
    title: "Next robot",
    modes: ["overview"],
    keys: ["Tab"],
    pad: ["RB"],
    hint: { overview: 15 },
    run: () => app().cycleSelection(1),
  });
  define({
    id: "robot.prev",
    group: "Fleet",
    icon: "←",
    title: "Previous robot",
    modes: ["overview"],
    keys: ["Shift+Tab"],
    pad: ["LB"],
    run: () => app().cycleSelection(-1),
  });
  W.robots.forEach((r, i) =>
    define({
      id: `robot.select.${r.id}`,
      group: "Fleet",
      icon: String(i + 1),
      title: `Select ${r.name}`,
      desc: () => r.task,
      modes: ["overview"],
      keys: i < 9 ? [String(i + 1)] : [],
      quiet: true,
      run: () => app().select(r.id, { fly: true }),
    }),
  );
  define({
    id: "selection.clear",
    group: "Fleet",
    icon: "∅",
    title: "Clear selection",
    modes: ["overview"],
    when: (s) => !!s.selected || !!s.selectedArea || s.group.size > 0,
    keys: ["Escape"],
    pad: ["B"],
    hidden: true,
    run: () => app().clearSelection(),
  });
  define({
    id: "map.selectAtCursor",
    group: "Map",
    icon: "◎",
    title: "Select what's under the reticle",
    modes: ["overview"],
    pad: ["A"],
    hint: { overview: 10 },
    hidden: true,
    run: () => app().selectAtCursor(),
  });
  define({
    id: "group.toggle",
    group: "Fleet",
    icon: "⊕",
    title: (a) => (a.robot && S().group.has(a.robot.id) ? `Take ${a.robot.name} out of the group` : `Add ${name(a)} to the group`),
    desc: "Groups are what tasks are given (Shift+click on the map or roster too)",
    modes: ["overview"],
    needs: ["robot"],
    keys: ["X"],
    hint: { overview: 18 },
    run: ({ robot }) => app().toggleGroup(robot),
  });
  define({
    id: "group.drones",
    group: "Fleet",
    icon: "⊕",
    title: "Group every free drone",
    desc: "Drones not on a task and not flown by someone",
    modes: ["overview"],
    run: () => {
      const g = S().group;
      g.clear();
      for (const r of W.robots) if (r.kind === "mu" && !r.area && !r.controller) g.add(r.id);
      return `Group: ${g.size} drones`;
    },
  });
  define({
    id: "group.clear",
    group: "Fleet",
    icon: "⊖",
    title: "Clear the group",
    modes: ["overview"],
    when: (s) => s.group.size > 0,
    keys: ["Shift+X"],
    run: () => S().group.clear(),
  });

  // ---- One robot -----------------------------------------------------------

  define({
    id: "robot.remote",
    group: "Robot",
    icon: "◉",
    title: (a) => {
      if (!a.robot) return "Remote into robot…";
      const observing = a.robot.controller && a.robot.controller !== me();
      if (S().mode === "remote") return observing ? `Hop to ${a.robot.name} (observe)` : `Hop to ${a.robot.name}`;
      return observing ? `Observe ${a.robot.name}` : `Remote into ${a.robot.name}`;
    },
    desc: "See through its camera and take the sticks",
    needs: ["robot"],
    robotFilter: (r, s) => r.id !== s.possessed,
    keys: { overview: ["F", "Enter"] },
    pad: { overview: ["Y"] },
    hint: { overview: 1 },
    run: ({ robot }) => (S().mode === "remote" ? app().hop(robot) : app().enterRemote(robot)),
  });
  define({
    id: "robot.goto",
    group: "Robot",
    icon: "➤",
    title: (a) => `Fly ${name(a)} to point…`,
    desc: "Pick a point on the map; it holds there",
    modes: ["overview"],
    needs: ["robot", "point"],
    check: (s, a) => all(mobile(a.robot), canCommand(a.robot)),
    keys: ["G"],
    hint: { overview: 3 },
    run: ({ robot, point }) => {
      const left = detach(robot);
      robot.mode = "GUIDED";
      robot.target = { x: point.x, y: point.y, alt: Math.max(robot.alt, 30), label: point.label };
      robot.task = `Flying to ${point.label ?? "point"}`;
      return `${robot.name}: flying to point${left}`;
    },
  });
  define({
    id: "robot.unlook",
    group: "Robot",
    icon: "👁",
    title: (a) => `Stop ${name(a)} looking at its point`,
    desc: "A drone goes back to flying its own way; a camera goes back to scanning",
    modes: ["overview"],
    needs: ["robot"],
    // Same key as pointing it: L used to be a one-way door, with the way
    // back buried in the command list.
    when: (s) => {
      const r = W.robot(s.selected);
      return !!r?.look && !r.area;
    },
    keys: ["L"],
    check: (s, a) => (a.robot.look && !a.robot.area ? true : `${a.robot.name} isn't looking at a point`),
    run: ({ robot }) => {
      robot.look = null;
      if (robot.kind === "ptz") {
        robot.mode = "SCAN";
        robot.scanBase = robot.hdg;
      }
      return `${robot.name}: aiming itself again`;
    },
  });
  define({
    id: "robot.look",
    group: "Robot",
    icon: "👁",
    title: (a) => `Point ${name(a)}'s camera at…`,
    desc: "Keep the camera on a spot (a drone turns to face it; a PTZ pans to it)",
    modes: ["overview"],
    needs: ["robot", "point"],
    check: (s, a) => canCommand(a.robot),
    keys: ["L"],
    run: ({ robot, point }) => {
      robot.look = { x: point.x, y: point.y };
      if (robot.kind === "ptz") robot.mode = "TRACK";
      return `${robot.name}: looking at point`;
    },
  });
  define({
    id: "remote.circle",
    group: "Remote",
    icon: "↻",
    // Whichever camera you're watching it from: the full view, or the peek
    // window in the corner. Shift+O everywhere, because O already means
    // orbit a point and one key should mean one thing.
    title: () => {
      const r = watched();
      const who = r?.track ? W.trackableName(r.track) : "it";
      return r?.circle ? `Stop circling ${who}` : `Circle ${who}`;
    },
    desc: "Fly round what you're watching, so the camera gets every side of it rather than one",
    modes: ["remote", "overview"],
    when: (s) => {
      const r = W.robot(s.possessed ?? s.peek);
      return !!r && r.mode === "FOLLOW" && (s.mode === "remote" || !!s.peek);
    },
    check: () => {
      const r = watched();
      if (!r) return "Nothing to circle";
      if (r.mode !== "FOLLOW") return `${r.name} isn't following anything`;
      return true;
    },
    keys: { remote: ["Shift+O"], overview: ["Shift+O"] },
    hint: { remote: 12 },
    run: () => {
      const r = watched();
      r.circle = !r.circle;
      W.sayCircling(r);
      return `${r.name}: ${r.circle ? "circling" : "trailing"} ${W.trackableName(r.track)}`;
    },
  });

  define({
    id: "robot.orbitStop",
    group: "Robot",
    icon: "↻",
    title: (a) => `Stop ${name(a)} orbiting`,
    desc: "Hover where it is instead of going round and round",
    modes: ["overview"],
    needs: ["robot"],
    // Same key as starting one: O went round for ever with no way back.
    when: (s) => W.robot(s.selected)?.mode === "ORBIT",
    check: (s, a) => all(mobile(a.robot), canCommand(a.robot), a.robot.mode === "ORBIT" || `${a.robot.name} isn't orbiting`),
    keys: ["O"],
    run: ({ robot }) => {
      robot.orbit = null;
      robot.mode = "LOITER";
      robot.hold = { x: robot.x, y: robot.y, alt: robot.alt };
      robot.task = "Holding";
      return `${robot.name}: stopped orbiting`;
    },
  });
  define({
    id: "robot.orbit",
    group: "Robot",
    icon: "↻",
    title: (a) => `Orbit point with ${name(a)}…`,
    desc: "Circle a point at 40 m, camera on it",
    modes: ["overview"],
    needs: ["robot", "point"],
    check: (s, a) => all(mobile(a.robot), canCommand(a.robot)),
    keys: ["O"],
    run: ({ robot, point }) => {
      const left = detach(robot);
      robot.mode = "ORBIT";
      robot.orbit = { x: point.x, y: point.y, r: 40, alt: Math.max(robot.alt, 35) };
      robot.task = `Orbiting ${point.label ?? "point"}`;
      return `${robot.name}: orbiting${left}`;
    },
  });
  define({
    id: "robot.cutLink",
    group: "Robot",
    icon: "⌁",
    title: (a) => `Demo: cut the link to ${name(a)} for a minute`,
    desc: "Shows what it does without one: keeps following, finishes its lane and comes back into range, holds if flown by hand, otherwise comes home",
    modes: ["overview"],
    needs: ["robot"],
    check: (s, a) => all(mobile(a.robot), flying(a.robot)),
    run: ({ robot }) => {
      robot.jamUntil = W.t + 60;
      return `${robot.name}: link cut for 60 s`;
    },
  });
  define({
    id: "robot.hold",
    group: "Robot",
    icon: "❚❚",
    title: (a) => `Hold ${name(a)} here`,
    desc: "Stop and hover where it is",
    modes: ["overview"],
    needs: ["robot"],
    check: (s, a) => all(mobile(a.robot), canCommand(a.robot), flying(a.robot)),
    keys: ["H"],
    run: ({ robot }) => {
      const left = detach(robot);
      robot.mode = "LOITER";
      robot.hold = { x: robot.x, y: robot.y, alt: robot.alt };
      robot.task = "Holding";
      return `${robot.name}: holding${left}`;
    },
  });
  define({
    id: "robot.resume",
    group: "Robot",
    icon: "▶",
    title: (a) => (a.robot?.area ? `Hand ${a.robot.name} back to ${a.robot.area}` : a.robot?.mission ? `Resume ${a.robot.mission.name}` : "Resume mission"),
    desc: "Back to its mission or task; hands the sticks back if you're flying it",
    needs: ["robot"],
    when: (s) => s.mode !== "remote" || (!s.observing && !s.camOnly),
    check: (s, a) =>
      all(canCommand(a.robot), a.robot.mission || a.robot.area ? true : `${a.robot.name} has no mission or task`),
    keys: ["M"],
    pad: { remote: ["Y"] },
    hint: { remote: 30 },
    run: ({ robot }) => {
      // Flying it yourself: the autopilot takes over, you keep the camera.
      const mine = S().possessed === robot.id && robot.kind === "mu";
      if (robot.area) {
        if (mine) app().cameraOnly();
        return `${robot.name}: back on ${robot.area}${mine ? " · you keep the camera" : ""}`;
      }
      if (mine) app().cameraOnly();
      autopilot(robot);
      robot.mode = robot.alt < 0.2 ? "TAKEOFF" : "AUTO";
      if (robot.mode === "TAKEOFF") setTimeout(() => robot.mode === "LOITER" && (robot.mode = "AUTO"), 9000);
      robot.task = robot.mission.name;
      return `${robot.name}: resuming ${robot.mission.name}`;
    },
  });
  define({
    id: "robot.rtl",
    group: "Robot",
    icon: "⌂",
    title: (a) => `Return ${name(a)} to launch`,
    desc: "Climb to 38 m, fly home, land",
    needs: ["robot"],
    check: (s, a) => all(mobile(a.robot), canCommand(a.robot), flying(a.robot)),
    keys: ["Shift+R"],
    run: ({ robot }) => {
      autopilot(robot);
      const left = detach(robot);
      robot.mode = "RTL";
      robot.task = "Returning to launch";
      return `${robot.name}: returning to launch${left}`;
    },
  });
  define({
    id: "robot.land",
    group: "Robot",
    icon: "⤓",
    title: (a) => `Land ${name(a)} here`,
    desc: "Descend and land where it is",
    needs: ["robot"],
    check: (s, a) => all(mobile(a.robot), canCommand(a.robot), flying(a.robot)),
    keys: ["Shift+L"],
    run: ({ robot }) => {
      autopilot(robot);
      const left = detach(robot);
      robot.mode = "LAND";
      robot.task = "Landing";
      return `${robot.name}: landing${left}`;
    },
  });
  define({
    id: "robot.takeoff",
    group: "Robot",
    icon: "⤒",
    title: (a) => `Take off ${name(a)}`,
    desc: "Climb to 30 m and hold",
    modes: ["overview"],
    needs: ["robot"],
    check: (s, a) => all(mobile(a.robot), canCommand(a.robot), a.robot.alt < 0.2 ? true : `${a.robot.name} is already flying`),
    keys: ["Shift+T"],
    run: ({ robot }) => {
      const left = detach(robot);
      robot.mode = "TAKEOFF";
      robot.task = "Taking off";
      return `${robot.name}: taking off${left}`;
    },
  });
  define({
    id: "robot.follow",
    group: "Map",
    icon: "⌖",
    title: (a) => (S().follow && S().follow === a.robot?.id ? "Stop following" : `Follow ${name(a)} with the map`),
    desc: "Keep it centred; dragging the map stops",
    modes: ["overview"],
    needs: ["robot"],
    keys: ["T"],
    pad: ["LS"],
    run: ({ robot }) => app().toggleFollow(robot),
  });
  define({
    id: "robot.peek",
    group: "Robot",
    icon: "▣",
    title: (a) => (S().peek ? "Close camera peek" : `Peek ${name(a)}'s camera`),
    desc: "Watch its camera in a corner without taking control",
    modes: ["overview"],
    needs: ["robot"],
    keys: ["P"],
    pad: { overview: ["Right"] },
    hint: { overview: 25 },
    run: ({ robot }) => {
      S().peek = S().peek ? null : robot.id;
    },
  });
  define({
    id: "robot.requestControl",
    group: "Robot",
    icon: "✋",
    title: (a) => (a.robot?.controller ? `Ask ${a.robot.controller} for ${a.robot.name}` : "Request control…"),
    desc: "Another operator has the sticks; ask them to hand over",
    needs: ["robot"],
    when: (s) => s.mode !== "remote" || s.observing,
    robotFilter: (r) => !!r.controller && r.controller !== me(),
    keys: { remote: ["Enter"] },
    pad: { remote: ["Y"] },
    hint: { remote: 5 },
    check: (s, a) => (a.robot.controller && a.robot.controller !== me() ? true : `Nobody else is flying ${a.robot.name}`),
    run: ({ robot }) => app().requestControl(robot),
  });

  // ---- Remote (possessed) --------------------------------------------------

  // Remoting into a drone gives you its camera only; it keeps flying its
  // task (look at something while escorting the convoy). Flying it is this
  // second, confirmed step.
  define({
    id: "remote.takeControls",
    group: "Remote",
    icon: "🕹",
    title: () => `Take the flight controls of ${W.robot(S().possessed)?.name ?? "it"}`,
    desc: "Fly it yourself. It leaves its task until you hand it back or let go",
    modes: ["remote"],
    when: (s) => s.camOnly && W.robot(s.possessed)?.kind === "mu",
    keys: { remote: ["Enter"] },
    pad: { remote: ["Y"] },
    hint: { remote: 5 },
    confirm: "Take the flight controls? The drone stops what it's doing until you hand it back.",
    check: () => canCommand(W.robot(S().possessed)),
    run: () => app().takeControls(),
  });

  define({
    id: "remote.cameraAuto",
    group: "Remote",
    icon: "↺",
    title: () => {
      const r = W.robot(S().possessed);
      return `Hand the camera back to ${r?.name ?? "it"}${r?.area ? ` (${r.area})` : r?.kind === "ptz" && !r?.look ? " (scanning)" : ""}`;
    },
    desc: "It aims itself again, as before you moved it; you keep watching",
    modes: ["remote"],
    when: (s) => s.camOnly,
    check: () => (W.robot(S().possessed)?.camHeld ? true : "It's already aiming itself"),
    keys: { remote: ["M"] },
    hint: { remote: 6 },
    run: () => app().cameraAuto(),
  });

  define({
    id: "remote.release",
    group: "Remote",
    icon: "⏏",
    title: () => (S().observing ? "Stop observing" : "Release and return to fleet view"),
    desc: "It holds where it is, or goes back to its task",
    modes: ["remote"],
    keys: ["Escape"],
    pad: ["B"],
    hint: { remote: 1 },
    run: () => app().exitRemote(),
  });
  define({
    id: "remote.hopNext",
    group: "Remote",
    icon: "⇥",
    title: "Hop to next robot",
    desc: "Release this one and take the next",
    modes: ["remote"],
    keys: ["Tab"],
    pad: ["RB"],
    hint: { remote: 10 },
    run: () => app().hopBy(1),
  });
  define({
    id: "remote.hopPrev",
    group: "Remote",
    icon: "⇤",
    title: "Hop to previous robot",
    modes: ["remote"],
    keys: ["Shift+Tab"],
    pad: ["LB"],
    run: () => app().hopBy(-1),
  });
  define({
    id: "remote.mark",
    group: "Remote",
    icon: "✚",
    title: "Mark point at reticle",
    desc: "A shared marker where the camera's centre meets the ground",
    modes: ["remote"],
    needs: ["point"],
    pointFrom: "reticle",
    keys: ["X"],
    pad: ["A"],
    hint: { remote: 20 },
    run: ({ point }) => app().addMarker(point),
  });
  define({
    id: "remote.sendHere",
    group: "Remote",
    icon: "➤",
    title: (a) => (a.robot ? `Send ${a.robot.name} to reticle point` : "Send a robot to reticle point…"),
    desc: "Point with this camera, task another robot",
    modes: ["remote"],
    needs: ["robot", "point"],
    askRobot: true,
    robotFilter: (r, s) => r.id !== s.possessed && W.mobile(r),
    pointFrom: "reticle",
    check: (s, a) => canCommand(a.robot),
    keys: ["V"],
    run: (a) => byId.get("robot.goto").run({ ...a, point: { ...a.point, label: "reticle point" } }),
  });
  define({
    id: "remote.watchHere",
    group: "Tasks",
    icon: "◎",
    title: "Point watch at reticle…",
    desc: "Start a watch where this camera is looking; choose who backs it",
    modes: ["remote"],
    needs: ["robots", "point"],
    pointFrom: "reticle",
    run: (a) => byId.get("area.watch").run(a),
  });
  const camsOf = (r) => ["eo", r?.thermal && "ir", r?.ndvi && "ndvi"].filter(Boolean);
  // The camera after the one showing, or null when daylight is all it has.
  const nextCam = (r) => {
    const cams = camsOf(r);
    if (cams.length < 2) return null;
    return cams[(Math.max(0, cams.indexOf(S().cam ?? "eo")) + 1) % cams.length];
  };
  const fittedTo = () => {
    const names = (k) => W.robots.filter((x) => x[k]).map((x) => x.name.replace(/^sim\//, "")).join(" and ");
    return `thermal: ${names("thermal")} · plant health: ${names("ndvi")}`;
  };
  define({
    id: "remote.ir",
    group: "Remote",
    icon: "◐",
    // One key steps through the cameras this aircraft carries: daylight,
    // then thermal or plant-health if it has one, then back.
    title: () => {
      const next = nextCam(watched());
      return next == null ? "Other cameras · none fitted to this one" : { eo: "Switch to daylight camera", ir: "Switch to thermal camera", ndvi: "Switch to plant-health camera (NDVI)" }[next];
    },
    desc: () => (nextCam(watched()) == null ? fittedTo() : ""),
    // In the full camera view, and on the map while a peek is open: the
    // small window is a camera too, and thermal is often the one you want
    // a glance at.
    modes: ["overview", "remote"],
    when: (s) => s.mode === "remote" || !!s.peek,
    keys: ["I"],
    pad: { remote: ["Left"] },
    hint: { overview: 26 },
    // Says so rather than doing nothing: a key that works on one aircraft
    // and is dead on the next reads as broken.
    run: () => {
      const r = watched();
      const next = nextCam(r);
      if (next == null) return `${r?.name ?? "This one"} has only the daylight camera · ${fittedTo()}`;
      S().cam = next;
      S().ir = next === "ir";
    },
  });
  define({
    id: "remote.irPalette",
    group: "Remote",
    icon: "◑",
    title: () => `Thermal palette: ${GCS.fpv.IR_PALETTES[S().irPalette].name.toLowerCase()} · change`,
    desc: "White hot, black hot, ironbow",
    modes: ["overview", "remote"],
    keys: ["Shift+I"],
    when: (s) => (s.mode === "remote" || !!s.peek) && s.cam === "ir" && !!watched()?.thermal,
    run: () => {
      const order = Object.keys(GCS.fpv.IR_PALETTES);
      S().irPalette = order[(order.indexOf(S().irPalette) + 1) % order.length];
      return `Thermal: ${GCS.fpv.IR_PALETTES[S().irPalette].name.toLowerCase()}`;
    },
  });
  define({
    id: "remote.precision",
    group: "Remote",
    icon: "◇",
    title: () => (S().precision ? "Normal control" : "Precision control"),
    desc: "Slow everything down, for close work",
    modes: ["remote"],
    keys: ["C"],
    pad: ["Right"],
    run: () => {
      S().precision = !S().precision;
    },
  });
  define({
    id: "remote.levelCamera",
    group: "Remote",
    icon: "─",
    title: "Level the camera",
    modes: ["remote"],
    when: (s) => !s.observing,
    keys: ["Z"],
    pad: ["RS"],
    run: () => {
      const r = W.robot(S().possessed);
      W.holdCamera(r);
      r.gimbal = 0;
      r.zoom = 1;
    },
  });

  // ---- Tasks -------------------------------------------------------------

  const drones = (rs) => rs.filter((r) => r.kind === "mu");
  const areaRobots = (kind) => (r) => (kind === "survey" ? W.mobile(r) : true);
  // Each kind of task comes from a licensed package on the task server.
  const installed = (kind) => () => W.taskInstalled(kind);
  const freeCheck = (s, a, kind) => {
    const inst = W.taskInstalled(kind);
    if (inst !== true) return inst;
    const busy = (a.robots ?? []).filter((r) => r.controller && r.controller !== me());
    if (busy.length) return `${names(busy)}: flown by someone else`;
    return true;
  };

  define({
    id: "area.watch",
    available: installed("watch"),
    group: "Tasks",
    icon: "◎",
    title: (a) => (a.robots?.length ? `Point watch with ${names(a.robots)}…` : "Point watch…"),
    desc: "Keep a point under continuous watch; drones take turns, going home to charge",
    modes: ["overview"],
    needs: ["robots", "point"],
    shapeFirst: true,
    allowNone: true,
    check: (s, a) => freeCheck(s, a, "watch"),
    keys: ["Shift+W"],
    hint: { overview: 40 },
    run: ({ robots, point, crew }) => {
      const a = W.addArea({ kind: "watch", geom: { type: "point", x: point.x, y: point.y }, robots, crew });
      app().selectArea(a.id);
      return `${a.id} point watch: ${names(robots)}`;
    },
  });
  define({
    id: "zone.add",
    group: "Tasks",
    icon: "⊘",
    title: () => "Keep-out area…",
    desc: "Fence off a shape: robots go round it, surveys leave it out, and you are told if one is flown in by hand",
    modes: ["overview"],
    needs: ["polygon"],
    keys: ["Shift+K"],
    run: ({ polygon }) => {
      const z = W.addZone(polygon);
      if (!z) return app().toast("That would fence off the landing pads", "warn");
      return `${z.name} set · ${W.areas.filter((a) => a.kind === "survey" && !a.done).length ? "surveys replanned round it" : "robots will go round it"}`;
    },
  });
  define({
    id: "zone.remove",
    group: "Tasks",
    icon: "⊘",
    available: () => W.zones.length > 0,
    title: (a) => {
      const z = (a.point && W.zoneAt(a.point.x, a.point.y)) || W.zones[W.zones.length - 1];
      return z ? `Remove ${z.name}` : "Remove a keep-out area";
    },
    desc: "Opens it to flying again (the one you clicked in, or the newest)",
    modes: ["overview"],
    needs: [],
    run: ({ point }) => {
      const z = (point && W.zoneAt(point.x, point.y)) || W.zones[W.zones.length - 1];
      if (!z) return "No keep-out areas";
      W.removeZone(z);
      return `${z.name} removed`;
    },
  });
  define({
    id: "area.patrol",
    available: installed("patrol"),
    group: "Tasks",
    icon: "⇋",
    title: (a) => `${a.point && !a.line ? "Patrol from here" : "Patrol a line or perimeter"}${a.robots?.length ? ` with ${names(a.robots)}` : ""}…`,
    desc: "Back and forth along a line, or round a perimeter (click the first point to close it); drones take turns",
    modes: ["overview"],
    needs: ["robots", "line"],
    shapeFirst: true,
    allowNone: true,
    check: (s, a) => all(freeCheck(s, a, "patrol"), !a.robots.length || drones(a.robots).length ? true : "A patrol needs at least one drone"),
    keys: ["Shift+P"],
    run: ({ robots, line }) => {
      const closed = !!line.closed;
      const a = W.addArea({ kind: "patrol", geom: { type: "line", pts: [...line], closed }, robots, name: closed ? "Perimeter patrol" : undefined });
      app().selectArea(a.id);
      return `${a.id} line patrol: ${names(robots)}`;
    },
  });
  define({
    id: "area.survey",
    available: installed("survey"),
    group: "Tasks",
    icon: "▦",
    title: (a) => `${a.point && !a.polygon ? "Survey an area from here" : "Area survey"}${a.robots?.length ? ` with ${names(a.robots)}` : ""}…`,
    desc: "Cover an area once, in lanes; removes itself when done",
    modes: ["overview"],
    needs: ["robots", "polygon"],
    shapeFirst: true,
    allowNone: true,
    robotFilter: areaRobots("survey"),
    canSearch: true,
    check: (s, a) => all(freeCheck(s, a, "survey"), !a.robots.length || drones(a.robots).length ? true : "A survey needs drones"),
    keys: ["Shift+S"],
    run: ({ robots, polygon, crew, searching, wanted, product, outward }) => {
      const a = W.addArea({ kind: "survey", geom: { type: "area", pts: polygon }, robots, crew, searching, wanted, product, outward, name: outward ? "Search outward" : undefined });
      if (product === "health" && !S().layers.health) app().toggleLayer("health", true);
      app().selectArea(a.id);
      return `${a.id} survey: ${names(robots)}`;
    },
  });
  define({
    id: "area.follow",
    available: installed("follow"),
    group: "Tasks",
    icon: "↝",
    title: (a) => {
      const t = a.target ?? (a.point && W.trackableNear(a.point.x, a.point.y));
      const what = t ? t.name : "something";
      return a.robots?.length ? `Follow ${what} with ${names(a.robots)}…` : `Follow ${what}…`;
    },
    desc: "Keep a moving thing in view (the convoy, a TAK team, a detected person, a robot); drones take turns",
    modes: ["overview"],
    needs: ["robots", "target"],
    shapeFirst: true,
    allowNone: true,
    check: (s, a) => freeCheck(s, a, "follow"),
    keys: ["Shift+F"],
    run: ({ robots, target: t }) => {
      if (robots.some((r) => r.id === t.ref)) return `${t.name} can't follow itself`;
      const a = W.addArea({ kind: "follow", geom: { type: "object", ref: t.ref }, robots, name: `Follow ${t.name}` });
      app().selectArea(a.id);
      return `${a.id} follow ${t.name}: ${names(robots)}`;
    },
  });
  define({
    id: "area.focus",
    group: "Tasks",
    icon: "⌖",
    title: (a) => (a.op ? `Show ${a.op.id} ${a.op.name}` : "Show task…"),
    desc: (a) => a.op?.status,
    modes: ["overview"],
    needs: ["op"],
    run: ({ op }) => app().selectArea(op.id, { fly: true }),
  });
  // The lists filtered to what's connected: a task's robots, a robot's tasks.
  define({
    id: "area.robots",
    group: "Tasks",
    icon: "⌕",
    title: (a) => (a.op ? `Show ${a.op.id}'s robots` : "Show a task's robots…"),
    desc: "Filter the Robots list to the robots on this task",
    modes: ["overview"],
    needs: ["op"],
    run: ({ op }) => {
      S().filter.robots = op.id;
      S().showRoster = true;
      app().rosterTab("robots");
    },
  });
  define({
    id: "robot.tasks",
    group: "Robot",
    icon: "⌕",
    title: (a) => (a.robot ? `Show ${a.robot.name}'s tasks` : "Show a robot's tasks…"),
    desc: "Filter the Tasks list to the tasks this robot is on",
    modes: ["overview"],
    needs: ["robot"],
    run: ({ robot }) => {
      S().filter.areas = robot.id;
      S().showRoster = true;
      app().rosterTab("areas");
    },
  });
  define({
    id: "area.add",
    group: "Tasks",
    icon: "⊕",
    title: (a) => (a.op ? `Assign ${a.robots ? names(a.robots) : "robots"} to ${a.op.id} ${a.op.name}` : a.robots ? `Assign ${names(a.robots)} to a task…` : "Assign robots to a task…"),
    desc: "They take turns on it; a robot on another task moves over",
    modes: ["overview"],
    needs: ["op", "robots"],
    robotFilter: (r, s, a) => !a?.op || r.area !== a.op.id,
    check: (s, a) => freeCheck(s, a, a.op.kind),
    run: ({ op, robots }) => {
      for (const r of robots) {
        if (r.area === op.id) continue;
        if (S().possessed === r.id) app().exitRemote();
        W.assign(r, op);
      }
      return `${names(robots)} now backing ${op.id}`;
    },
  });
  define({
    id: "area.unassign",
    group: "Tasks",
    icon: "⊖",
    title: (a) => (a.robot?.area ? `Take ${a.robot.name} off ${a.robot.area}` : "Take robot off its task"),
    desc: "It holds where it is",
    modes: ["overview"],
    needs: ["robot"],
    check: (s, a) => (a.robot.area ? true : `${a.robot.name} isn't on a task`),
    run: ({ robot }) => {
      const a = robot.area;
      W.unassign(robot);
      return `${robot.name} off ${a}`;
    },
  });
  define({
    id: "area.relieve",
    group: "Tasks",
    icon: "⇄",
    title: (a) => (a.op ? `Rotate ${a.op.id} now` : "Rotate now…"),
    desc: "Send the best spare out and bring the one on station home",
    modes: ["overview"],
    needs: ["op"],
    check: (s, a) => (a.op.kind !== "survey" || !a.op.done ? (a.op.robots.some((id) => W.robot(id).role === "station") ? true : "Nobody is on station") : "Finished"),
    run: ({ op }) => {
      op.relieveAt = 101;
      setTimeout(() => (op.relieveAt = 30), 500);
      return `${op.id}: rotating`;
    },
  });
  define({
    id: "area.keep",
    group: "Tasks",
    icon: "📌",
    title: (a) => (a.op ? (a.op.keep === "until removed" ? `${a.op.id}: remove itself when done` : `${a.op.id}: keep until removed`) : "Change when it ends…"),
    desc: (a) => (a.op ? `Now: ${a.op.keep}` : ""),
    modes: ["overview"],
    needs: ["op"],
    run: ({ op }) => {
      op.keep = op.keep === "until removed" ? "until done" : "until removed";
      return `${op.id}: ${op.keep}`;
    },
  });
  define({
    id: "area.reshape",
    group: "Tasks",
    icon: "✎",
    title: (a) => (a.op ? `${a.op.kind === "watch" ? "Move" : a.op.kind === "follow" ? "Follow something else for" : "Redraw"} ${a.op.id} ${a.op.name}…` : "Move or redraw a task…"),
    desc: "Or drag its handles on the map: vertices move, midpoints add a point, right-click deletes one",
    modes: ["overview"],
    needs: ["op"],
    keys: ["Shift+E"],
    hint: { overview: 12 },
    run: ({ op }) => {
      app().selectArea(op.id);
      const g = op.geom;
      if (g.type === "object") return execute(byId.get("area.retarget"), { op });
      const kind = g.type === "point" ? "point" : g.type === "line" ? "line" : "polygon";
      app().pick(
        `${g.type === "point" ? "Move" : "Redraw"} ${op.id}`,
        (v) => {
          if (kind === "point") W.reshapeArea(op, { type: "point", x: v.x, y: v.y });
          else if (kind === "line") W.reshapeArea(op, { type: "line", pts: [...v], closed: !!v.closed });
          else W.reshapeArea(op, { type: "area", pts: v });
          app().toast(`${op.id} ${op.name}: ${kind === "point" ? "moved" : "redrawn"}`);
        },
        { kind },
      );
    },
  });
  // Tasks as data: each is a SpiriSynq object on the task server, shown and
  // edited as YAML (js/taskdata.js).
  define({
    id: "area.data",
    group: "Tasks",
    icon: "{}",
    title: (a) => (a.op ? `Data view: ${a.op.id} ${a.op.name} as YAML` : "Data view of a task (YAML)…"),
    desc: "Live; edit the spec and Apply to send it to the task server",
    modes: ["overview"],
    needs: ["op"],
    keys: ["Y"],
    hint: { overview: 18 },
    run: ({ op }) => {
      app().selectArea(op.id);
      GCS.taskdata.open(op);
    },
  });
  define({
    id: "area.copy",
    group: "Tasks",
    icon: "⧉",
    title: (a) => (a.op ? `Copy ${a.op.id} ${a.op.name} as YAML` : "Copy a task as YAML…"),
    desc: "Or Ctrl+C with it selected. Paste it back (Ctrl+V on the map) for a copy",
    modes: ["overview"],
    needs: ["op"],
    run: ({ op }) => GCS.taskdata.copyText(GCS.taskdata.toYaml(op), `${op.id} ${op.name}`),
  });
  define({
    id: "area.copyAll",
    group: "Tasks",
    icon: "⧉",
    title: "Copy every task as YAML",
    desc: "One document per task, separated by ---; paste them back to recreate the lot",
    modes: ["overview"],
    check: () => (W.areas.length ? true : "No tasks running"),
    run: () => GCS.taskdata.copyText(GCS.taskdata.toYamlAll(W.areas), `${W.areas.length} tasks`),
  });
  define({
    id: "area.paste",
    group: "Tasks",
    icon: "⎘",
    title: "Paste tasks from the clipboard",
    desc: "Makes new tasks from YAML (Ctrl+V on the map does the same). Robots already on a task are left out",
    modes: ["overview"],
    run: () => GCS.taskdata.pasteFromClipboard(),
  });
  define({
    id: "area.fromYaml",
    group: "Tasks",
    icon: "{}",
    title: "New task from YAML…",
    desc: "Write or paste one in the data view, then Create. From a task's data view, \"New from this\" starts from that one",
    modes: ["overview"],
    keys: ["Shift+Y"],
    run: () => GCS.taskdata.open(null),
  });

  // Contacts (the convoy, TAK members): keep one centred on the map.
  define({
    id: "target.mapFollow",
    group: "Map",
    icon: "⌖",
    title: (a) => (a.target && S().follow === a.target.ref ? `Stop following ${a.target.name}` : `Follow ${a.target?.name ?? "something"} with the map`),
    desc: "Keep it centred; dragging the map stops",
    modes: ["overview"],
    needs: ["target"],
    run: ({ target }) => app().toggleFollowTarget(target),
  });
  define({
    id: "area.retarget",
    group: "Tasks",
    icon: "↝",
    hidden: true,
    title: (a) => (a.op ? `${a.op.id}: follow something else…` : "Follow something else…"),
    modes: ["overview"],
    needs: ["op", "target"],
    run: ({ op, target }) => {
      if (op.robots.includes(target.ref)) return `${target.name} is on ${op.id}; it can't follow itself`;
      op.name = `Follow ${target.name}`;
      W.reshapeArea(op, { type: "object", ref: target.ref });
      return `${op.id} now following ${target.name}`;
    },
  });
  define({
    id: "area.steer",
    group: "Tasks",
    icon: "➚",
    title: (a) => (a.op ? `${a.op.id}: which way did they go…` : "Search: which way did they go…"),
    desc: "Drag from the last contact toward where they went; the search leans that way",
    modes: ["overview"],
    needs: ["op"],
    check: (s, a) => (a.op && !a.op.outward ? "Only a search working outward from a point can be steered" : true),
    keys: ["Shift+D"],
    run: ({ op }) => {
      app().pickSteer(op);
      return null;
    },
  });
  define({
    id: "area.pause",
    group: "Tasks",
    icon: "❚❚",
    title: (a) => (a.op ? `${a.op.paused ? "Resume" : "Pause"} ${a.op.id} ${a.op.name}` : "Pause or resume a task…"),
    desc: (a) => (a.op?.paused ? "Its robots pick up where they left off" : "Its robots hold where they are; nobody rotates"),
    modes: ["overview"],
    needs: ["op"],
    keys: ["Shift+Z"],
    hint: { overview: 16 },
    run: ({ op }) => {
      op.paused ? W.resumeArea(op) : W.pauseArea(op);
      return `${op.id} ${op.paused ? "paused" : "resumed"}`;
    },
  });
  define({
    id: "area.remove",
    group: "Tasks",
    icon: "✕",
    title: (a) => (a.op ? `Remove ${a.op.id} ${a.op.name}` : "Remove task…"),
    desc: "Its robots hold where they are",
    modes: ["overview"],
    needs: ["op"],
    confirm: "Remove this task? Its robots will hold where they are.",
    run: ({ op }) => {
      W.removeArea(op);
      if (S().selectedArea === op.id) S().selectedArea = null;
      return `${op.id} removed`;
    },
  });

  // ---- Points: markers we published, detections ------------------------------

  const isDet = (m) => W.isDetection(m);
  define({
    id: "mark.focus",
    group: "Points",
    icon: "⌖",
    title: (a) => (a.mark ? `Show ${a.mark.label ?? a.mark.id}` : "Show a marker or detection…"),
    modes: ["overview"],
    needs: ["mark"],
    run: ({ mark }) => app().selectMark(mark.id, { fly: true }),
  });
  define({
    id: "mark.remove",
    group: "Points",
    icon: "✕",
    title: (a) => (a.mark ? `Remove ${a.mark.label}` : "Remove a marker…"),
    desc: "Takes it off the map and off TAK",
    modes: ["overview", "remote"],
    needs: ["mark"],
    markFilter: (m) => !isDet(m),
    run: ({ mark }) => {
      W.removeMark(mark);
      if (S().selectedMark === mark.id) S().selectedMark = null;
      return `${mark.label} removed (and from TAK)`;
    },
  });
  define({
    id: "mark.move",
    group: "Points",
    icon: "✥",
    title: (a) => (a.mark ? `Move ${a.mark.label}…` : "Move a marker…"),
    desc: "Updates it on TAK too",
    modes: ["overview"],
    needs: ["mark"],
    markFilter: (m) => !isDet(m),
    hint: { overview: 13 },
    run: ({ mark }) =>
      app().pick(`Move ${mark.label}`, (p) => {
        [mark.x, mark.y] = [p.x, p.y];
        app().toast(`${mark.label} moved`);
      }),
  });
  define({
    id: "mark.dismiss",
    group: "Points",
    icon: "✕",
    title: (a) => (a.mark ? `Dismiss ${a.mark.kind} ${a.mark.id}` : "Dismiss a detection…"),
    desc: "A false alarm, or dealt with",
    modes: ["overview", "remote"],
    needs: ["mark"],
    markFilter: isDet,
    run: ({ mark }) => {
      W.removeMark(mark);
      if (S().selectedMark === mark.id) S().selectedMark = null;
      return `${mark.id} dismissed`;
    },
  });
  define({
    id: "mark.publish",
    group: "Points",
    icon: "⇪",
    title: (a) => (a.mark ? `Publish ${a.mark.kind} ${a.mark.id} to TAK` : "Publish a detection to TAK…"),
    desc: "Drops a marker where it is, shared with the ground team",
    modes: ["overview", "remote"],
    needs: ["mark"],
    markFilter: (m) => isDet(m) && !m.published,
    hint: { overview: 11 },
    run: ({ mark }) => {
      mark.published = true;
      const m = W.addMarker(mark.x, mark.y, me(), `${mark.kind} ${mark.id}`);
      m.snap = mark.snap;
      return `${m.label} published to TAK`;
    },
  });
  define({
    id: "mark.clearMine",
    group: "Points",
    icon: "⌫",
    title: "Remove all my markers",
    desc: "Everything you dropped, off the map and off TAK",
    modes: ["overview"],
    confirm: "Remove every marker you dropped? They go from TAK too.",
    check: () => (W.markers.some((m) => m.by === me()) ? true : "You haven't dropped any"),
    run: () => {
      const mine = W.markers.filter((m) => m.by === me());
      for (const m of mine) W.removeMark(m);
      S().selectedMark = null;
      return `${mine.length} marker${mine.length === 1 ? "" : "s"} removed`;
    },
  });
  define({
    id: "selection.delete",
    group: "General",
    icon: "✕",
    title: () => {
      const s = S();
      const m = W.mark(s.selectedMark);
      if (m) return isDet(m) ? `Dismiss ${m.id}` : `Remove ${m.label}`;
      const a = W.area(s.selectedArea);
      return a ? `Remove ${a.id} ${a.name}` : "Delete selected";
    },
    desc: "The selected marker, detection or task",
    modes: ["overview"],
    when: (s) => !!(s.selectedMark || s.selectedArea),
    keys: ["Delete", "Backspace"],
    quiet: true,
    hint: { overview: 14 },
    run: () => {
      const s = S();
      const m = W.mark(s.selectedMark);
      if (m) return execute(byId.get(isDet(m) ? "mark.dismiss" : "mark.remove"), { mark: m });
      const a = W.area(s.selectedArea);
      if (a) return execute(byId.get("area.remove"), { op: a });
    },
  });

  // ---- Dev: design variants under test ---------------------------------------

  define({
    id: "dev.hudStyle",
    group: "Dev",
    icon: "⚙",
    title: () => `Dev: HUD style → ${S().hudStyle === "pins" ? "classic markers" : "contact pins"}`,
    desc: () => `Now: ${S().hudStyle === "pins" ? "contact pins (rings, poles, symbols, merging)" : "classic (brackets and arrows)"}. Global, for comparing.`,
    run: () => {
      const s = S();
      s.hudStyle = s.hudStyle === "pins" ? "classic" : "pins";
      localStorage.setItem("gcs-hud", s.hudStyle);
      return `HUD: ${s.hudStyle === "pins" ? "contact pins" : "classic markers"}`;
    },
  });

  define({
    id: "dev.look",
    group: "Dev",
    icon: "⚙",
    title: () => `Dev: style → ${S().look === "openbridge" ? "SpiriGCS mockup" : "OpenBridge"}`,
    desc: () =>
      S().look === "openbridge"
        ? "Now: OpenBridge (the maritime design system's colours, type and components). Back to the mockup's own style."
        : "Restyle the UI with the OpenBridge maritime design system: its day and dusk palettes, Noto Sans, its buttons, selection and alert colours",
    run: () => {
      app().setLook(S().look === "openbridge" ? "gcs" : "openbridge");
      return `Style: ${S().look === "openbridge" ? "OpenBridge" : "SpiriGCS mockup"}`;
    },
  });

  define({
    id: "dev.outlines",
    group: "Dev",
    icon: "⚙",
    title: () => `Dev: outlines → ${GCS.map.outlines.mode === "all" ? "only what needs attention" : "every mode"}`,
    desc: () =>
      GCS.map.outlines.mode === "all"
        ? "Now: every mode has an outline colour. Switch to none while a robot is on a task, and a colour only for flown by hand, returning, or free."
        : "Now: an outline only for flown by hand, returning, or free (holding with no task). Switch to a colour for every mode.",
    run: () => {
      GCS.map.outlines.mode = GCS.map.outlines.mode === "all" ? "exception" : "all";
      return GCS.map.outlines.mode === "all" ? "Outlines: every mode" : "Outlines: only what needs attention";
    },
  });
  define({
    id: "dev.colours",
    group: "Dev",
    icon: "⚙",
    title: () => (GCS.colorsPanel.isOpen() ? "Dev: close colours" : "Dev: colours…"),
    desc: "A picker for every colour on the map that carries a meaning, with palettes to start from",
    run: () => GCS.colorsPanel.toggle(),
  });
  define({
    id: "dev.robotColours",
    group: "Dev",
    icon: "⚙",
    title: () => `Dev: robot colours → ${W.colorScheme === "one" ? "a colour per robot" : "one colour, numbered"}`,
    desc: () =>
      W.colorScheme === "one"
        ? "Now: every robot the friendly colour, told apart by number, colour kept for status. Back to a colour per robot. Reloads the page."
        : "Every robot the same friendly colour, told apart by its number; colour then only ever means status. Reloads the page.",
    run: () => {
      const next = W.colorScheme === "one" ? "each" : "one";
      let saved = false;
      try {
        localStorage.setItem("gcs-robot-colours", next);
        saved = localStorage.getItem("gcs-robot-colours") === next;
      } catch {}
      // The lists and chips take their colour when they're built, so reload;
      // where the browser won't remember the choice, a reload would only
      // undo it, so switch what can be switched in place.
      if (saved) location.reload();
      else W.setColorScheme(next);
    },
  });
  define({
    id: "dev.traffic",
    group: "Dev",
    icon: "⚙",
    title: () => `Dev: traffic flood → ${W.trafficOn ? "off" : "on"}`,
    desc: () =>
      W.trafficOn
        ? `Now: ${W.traffic.length} cars reported as unknown contacts. Turn off to clear them.`
        : "Fill every road and town curb with cars, each reported as its own unknown contact: the worst case for clutter.",
    run: () => {
      const n = W.setTraffic(!W.trafficOn);
      localStorage.setItem("gcs-traffic", W.trafficOn ? "1" : "0");
      return W.trafficOn ? `Traffic flood: ${n} car contacts` : "Traffic flood off";
    },
  });

  define({
    id: "dev.gisPackage",
    group: "Dev",
    icon: "⚙",
    title: () => `Dev: GIS task package → ${W.packages.gis.installed ? "uninstall" : "install"}`,
    desc: () =>
      W.packages.gis.installed
        ? "Take the licensed GIS package off the task server: survey can't be started, running surveys stop with their robots holding"
        : "Put the GIS package back: surveys can be started again and stopped ones carry on",
    run: () => {
      W.setPackage("gis", !W.packages.gis.installed);
      return `GIS task package ${W.packages.gis.installed ? "installed" : "uninstalled"}`;
    },
  });

  // ---- Alerts ----------------------------------------------------------------

  define({
    id: "alert.next",
    group: "Alerts",
    icon: "!",
    title: "Jump to next alert",
    desc: "Most urgent unacknowledged first",
    keys: ["Space"],
    pad: ["Up"],
    hint: { overview: 30, remote: 40 },
    check: () => (W.alerts.some((a) => !a.acked) ? true : "No unacknowledged alerts"),
    run: () => app().nextAlert(),
  });
  define({
    id: "alert.ack",
    group: "Alerts",
    icon: "✓",
    title: "Acknowledge alert",
    desc: "The one last jumped to, else the newest",
    keys: ["Shift+Space"],
    pad: ["Down"],
    check: () => (W.alerts.some((a) => !a.acked) ? true : "No unacknowledged alerts"),
    run: () => app().ackAlert(),
  });
  define({
    id: "alert.ackAll",
    group: "Alerts",
    icon: "✓✓",
    title: "Acknowledge all alerts",
    check: () => (W.alerts.some((a) => !a.acked) ? true : "No unacknowledged alerts"),
    run: () => {
      W.alerts.forEach((a) => (a.acked = true));
    },
  });

  define({
    id: "alert.animals",
    group: "Alerts",
    icon: "🐾",
    title: () => (W.notifyAllAnimals ? "Stop notifying for small and medium animals" : "Notify for small and medium animals too"),
    desc: "Large animals always notify. The rest are marked on the map without a word unless this is on",
    run: () => {
      W.notifyAllAnimals = !W.notifyAllAnimals;
      return W.notifyAllAnimals ? "Every animal detected will notify" : "Only large animals will notify";
    },
  });

  // Alert thresholds as mission configuration: see W.ALERT_PROFILES. The
  // profile is picked for the job, the way a crew picks a radio plan, and
  // what it changes is what reaches the operator, not what the aircraft do.
  for (const p of W.ALERT_PROFILES) {
    define({
      id: `alert.profile.${p.id}`,
      group: "Alerts",
      icon: "◉",
      title: `Alert thresholds: ${p.name}`,
      desc: p.desc,
      check: () => (W.alertProfile === p.id ? "Already in use" : true),
      run: () => {
        W.setAlertProfile(p.id);
        const r = W.alertRules;
        GCS.ui.toast(`Alert thresholds: ${p.name} · battery ${r.batWarn}/${r.batCrit}% · link under ${r.linkWarn} · no route held ${r.noRouteHold}s`, "ok");
        GCS.ui.update();
      },
    });
  }

  // Scenarios (js/scenarios.js): the mockup arranged into a situation, for
  // showing someone what the thing is for rather than what it can do.
  define({
    id: "world.switch",
    group: "View",
    icon: "❄",
    title: () => (W.snow ? "World: back to the town (Halifax)" : "World: snow and trees"),
    desc: "Loads the other simulated world. The page reloads and anything running is lost",
    run: () => {
      const to = W.snow ? "town" : "snow";
      try {
        localStorage.setItem("gcs-world", to);
      } catch {
        // No storage here: the address carries it instead.
      }
      const u = new URL(location.href);
      u.searchParams.set("world", to);
      u.searchParams.delete("scenario");
      location.href = u.toString();
      return `Loading the ${to} world`;
    },
  });
  define({
    id: "scenario.lostPair",
    available: () => !!W.snow,
    group: "Alerts",
    icon: "⚲",
    title: "Scenario: two people overdue",
    desc: "A report of two people missing together in the stands; planning the search is yours",
    run: () => {
      GCS.scenarios.lostPair();
      return "Two people reported overdue";
    },
  });
  define({
    id: "scenario.sensorTrip",
    available: () => !!W.snow,
    group: "Alerts",
    icon: "◈",
    title: "Scenario: sensors on the trail",
    desc: "Ground sensors trip in turn: the ground team, a moose, two strangers. An aircraft goes to look by itself each time it should",
    run: () => {
      GCS.scenarios.tripwire();
      return "Six ground sensors armed";
    },
  });
  define({
    id: "scenario.submarine",
    available: () => !W.snow,
    group: "Alerts",
    icon: "⚲",
    title: "Scenario: unannounced submarine",
    desc: "A submarine comes up the harbour on the surface; the harbour patrol picks it up and the decision is yours",
    run: () => {
      GCS.scenarios.submarine();
      return "Harbour scenario running";
    },
  });
  define({
    id: "scenario.lostChild",
    available: () => !W.snow,
    group: "Alerts",
    icon: "⚲",
    title: "Scenario: missing child",
    desc: "A report comes in with a description and a last-seen place; planning the search is yours",
    run: () => {
      GCS.scenarios.lostChild();
    },
  });
  define({
    id: "scenario.wanderOff",
    available: () => !W.snow,
    group: "Alerts",
    icon: "⚲",
    title: "Scenario: wandered off the grounds",
    desc: "A child leaves a playground and walks seven blocks; the GCS raises what it sees and waits for you",
    run: () => {
      const r = GCS.scenarios.wanderOff();
      return r ? "Overwatch on the grounds. Watch the alerts." : "Could not start";
    },
  });
  define({
    id: "scenario.clear",
    group: "Alerts",
    icon: "⌫",
    title: "Scenario: end",
    desc: "Remove the scenario's people and tasks; the fleet goes back to what it was doing",
    check: () => (GCS.scenarios.state() ? true : "No scenario running"),
    run: () => {
      GCS.scenarios.clear();
      return "Scenario ended";
    },
  });

  // ---- Map & view ------------------------------------------------------------

  define({
    id: "view.fit",
    group: "Map",
    icon: "⤢",
    title: "Fit all robots",
    modes: ["overview"],
    keys: ["Home"],
    pad: { overview: ["Left"] },
    run: () => app().fitAll(),
  });
  define({
    id: "view.north",
    group: "Map",
    icon: "N",
    title: "North up",
    modes: ["overview"],
    keys: ["N"],
    pad: { overview: ["RS"] },
    run: () => app().northUp(),
  });
  define({
    id: "view.tilt",
    group: "Map",
    icon: "◢",
    title: () => (GCS.app.isTilted() ? "Flat map (2D)" : "Tilted map (3D)"),
    modes: ["overview"],
    keys: ["V"],
    run: () => app().toggleTilt(),
  });
  define({
    id: "view.roster",
    group: "Map",
    icon: "▤",
    title: () => (S().showRoster ? "Hide roster" : "Show roster"),
    modes: ["overview"],
    keys: ["["],
    pad: { overview: ["View"] },
    run: () => {
      S().showRoster = !S().showRoster;
    },
  });
  define({
    id: "view.rosterTab",
    group: "Map",
    icon: "⇆",
    title: "Roster: next tab",
    desc: "Robots, tasks, and points (markers and detections)",
    modes: ["overview"],
    keys: ["]"],
    run: () => app().rosterTab(),
  });
  define({
    id: "view.history",
    group: "Map",
    icon: "↺",
    title: "History",
    desc: "Commands you've run from the palette, to see or run again",
    modes: ["overview"],
    run: () => app().rosterTab("history"),
  });
  define({
    id: "view.assistant",
    group: "Map",
    icon: "✉",
    title: "Assistant",
    desc: "Talk to the assistant (a mock: no AI is connected)",
    modes: ["overview"],
    run: () => app().rosterTab("assistant"),
  });
  define({
    id: "view.theme",
    group: "Map",
    icon: "◐",
    title: () => (S().theme === "day" ? "Dark theme (low light)" : "Day theme (sunlight)"),
    desc: "Light, high-contrast for daylight; dark for dusk and night",
    keys: ["Shift+D"],
    run: () => {
      app().setTheme(S().theme === "day" ? "dark" : "day");
      return S().theme === "day" ? "Day theme" : "Dark theme";
    },
  });
  // Map layers: one toggle each, plus the base map. The Layers panel is a
  // view onto these.
  const LAYER_KEYS = { mesh: ["Shift+M"], thumbs: ["B"] };
  for (const ly of GCS.map.LAYERS) {
    define({
      id: `layer.${ly.id}`,
      group: "Layers",
      icon: "◧",
      title: () => `${S().layers[ly.id] ? "Hide" : "Show"} ${ly.label.toLowerCase()}`,
      desc: [GCS.map.LAYER_GROUPS.find((g) => g.id === ly.group)?.label, ly.desc].filter(Boolean).join(" · "),
      keys: LAYER_KEYS[ly.id] ?? [],
      run: () => app().toggleLayer(ly.id),
    });
  }
  // Every label at once, for looking at a busy map from far out.
  define({
    id: "view.labels",
    group: "Layers",
    icon: "◧",
    title: () => (GCS.map.LABEL_LAYERS.some((id) => S().layers[id]) ? "Hide all map labels" : "Show all map labels"),
    desc: "Robot labels, camera thumbnails, task labels and detection labels together; leaves the arrows, icons and diamonds",
    modes: ["overview"],
    keys: ["J"],
    run: () => {
      const on = !GCS.map.LABEL_LAYERS.some((id) => S().layers[id]);
      for (const id of GCS.map.LABEL_LAYERS) app().toggleLayer(id, on);
      return on ? "Map labels shown" : "Map labels hidden";
    },
  });
  for (const b of GCS.map.BASES) {
    define({
      id: `base.${b.id}`,
      group: "Layers",
      icon: "▭",
      title: `Base map: ${b.label}`,
      desc: b.desc,
      check: (s) => (GCS.worldId === "snow" && b.id !== "mock" ? "The snow world is not a real place" : s.base === b.id ? "Already showing" : true),
      run: () => app().setBase(b.id),
    });
  }
  define({
    id: "view.layers",
    group: "Layers",
    icon: "◧",
    title: () => (S().layersOpen ? "Close layers" : "Layers…"),
    desc: "Turn map layers on and off; choose the base map",
    modes: ["overview"],
    keys: ["Alt+L"],
    run: () => {
      S().layersOpen = !S().layersOpen;
    },
  });
  define({
    id: "point.marker",
    group: "Map",
    icon: "✚",
    title: "Drop marker…",
    desc: "A shared point of interest (goes to TAK)",
    modes: ["overview"],
    needs: ["point"],
    run: ({ point }) => app().addMarker(point),
  });
  define({
    id: "point.sendNearest",
    group: "Map",
    icon: "➤",
    title: "Send nearest free drone…",
    desc: "The closest flying drone that isn't busy with a mission or task",
    modes: ["overview"],
    needs: ["point"],
    run: ({ point }) => {
      const free = W.robots
        .filter((r) => W.mobile(r) && !r.controller && !r.area && r.alt > 0.2 && ["LOITER", "GUIDED", "ORBIT"].includes(r.mode))
        .sort((a, b) => W.dist(a, point) - W.dist(b, point));
      const r = free[0] ?? W.robots.find((r) => W.mobile(r) && !r.controller && !r.area && r.mode === "LANDED");
      if (!r) return "No free drone";
      app().select(r.id);
      return byId.get("robot.goto").run({ robot: r, point });
    },
  });

  // ---- Fleet-wide --------------------------------------------------------------

  const fleet = (verb, f) => () => {
    let n = 0;
    for (const r of W.robots) if (W.mobile(r) && canCommand(r) === true && f(r)) n++;
    return `${n} robot${n === 1 ? "" : "s"}: ${verb}`;
  };
  define({
    id: "fleet.hold",
    group: "Fleet",
    icon: "❚❚",
    title: "All robots: hold position",
    desc: "Pauses every task and stops every drone you can command; resume picks up again",
    modes: ["overview"],
    confirm: "Hold every drone? Every task pauses until you resume.",
    keys: ["Shift+H"],
    run: () => {
      let t = 0;
      for (const a of W.areas) if (!a.paused) (W.pauseArea(a), (a.fleetPaused = true), t++);
      const held = fleet("holding", (r) => {
        if (r.alt < 0.2 || r.area) return false;
        if (!["LOITER", "LANDED"].includes(r.mode)) r.fleetHeld = { mode: r.mode, task: r.task };
        r.mode = "LOITER";
        r.hold = { x: r.x, y: r.y, alt: r.alt };
        r.task = "Holding · fleet stop";
        return true;
      })();
      return `${t} task${t === 1 ? "" : "s"} paused · ${held}`;
    },
  });
  define({
    id: "fleet.resume",
    group: "Fleet",
    icon: "▶",
    title: "All robots: resume",
    desc: "Undo a fleet hold: paused tasks resume, held drones carry on",
    modes: ["overview"],
    check: () => (W.areas.some((a) => a.fleetPaused) || W.robots.some((r) => r.fleetHeld) ? true : "Nothing is on a fleet hold"),
    run: () => {
      let t = 0;
      let n = 0;
      for (const a of W.areas) if (a.fleetPaused) (W.resumeArea(a), (a.fleetPaused = false), t++);
      for (const r of W.robots) {
        if (!r.fleetHeld) continue;
        if (r.mode === "LOITER" && canCommand(r) === true) Object.assign(r, r.fleetHeld);
        r.fleetHeld = null;
        n++;
      }
      return `Resumed ${t} task${t === 1 ? "" : "s"}${n ? ` and ${n} robot${n === 1 ? "" : "s"}` : ""}`;
    },
  });
  define({
    id: "fleet.rtl",
    group: "Fleet",
    icon: "⌂",
    title: "All robots: return to launch",
    desc: "Ends every mission and task",
    modes: ["overview"],
    confirm: "Return every drone to launch? This ends their missions and tasks.",
    run: fleet("returning to launch", (r) => {
      if (r.alt < 0.2) return false;
      detach(r);
      r.mode = "RTL";
      r.task = "Returning to launch";
      return true;
    }),
  });

  // ---- Resolution & execution ------------------------------------------------

  function exists(cmd, s = S()) {
    return cmd.modes.includes(s.mode) && (cmd.when?.(s) ?? true);
  }

  function title(cmd, args = {}) {
    return typeof cmd.title === "function" ? cmd.title(args) : cmd.title;
  }

  // The hint bar's wording: the same commands, said in two or three words.
  // The bar is one line and what's selected is in plain view on the map, so
  // it leaves out the name of the robot, task or marker the full title
  // carries ("Peek camera", not "Peek mu-3's camera"). The palette and the
  // menus keep the full titles, where the name is what tells rows apart.
  const SHORT = {
    // The palette twice: everything, and only what applies to what's
    // selected. Said so, since "Commands" and "Actions" didn't tell them
    // apart; with nothing selected they're the same list, so the second
    // isn't shown (null).
    "palette.open": "All commands",
    "palette.context": () => {
      const s = S();
      return (s.mode === "overview" && (s.selectedArea || s.selectedTarget)) || app().defaultRobot() ? "Actions for this" : null;
    },
    "robot.next": "Next robot",
    "map.selectAtCursor": "Select",
    "group.toggle": (a) => (a.robot && S().group.has(a.robot.id) ? "Ungroup" : "Group"),
    "robot.remote": (a) => (a.robot?.controller && a.robot.controller !== me() ? "Observe" : S().mode === "remote" ? "Hop to it" : "Remote in"),
    "robot.goto": "Fly to point…",
    "robot.resume": (a) => (a.robot?.area ? "Hand back" : "Resume mission"),
    "robot.peek": () => (S().peek ? "Close peek" : "Peek camera"),
    "robot.requestControl": "Request control",
    "remote.takeControls": "Take controls",
    "remote.cameraAuto": "Hand camera back",
    "remote.release": () => (S().observing ? "Stop observing" : "Release"),
    "remote.hopNext": "Next robot",
    "remote.mark": "Mark point",
    "area.watch": "Point watch…",
    "area.reshape": (a) => (a.op?.kind === "watch" ? "Move task…" : a.op?.kind === "follow" ? "Follow another…" : "Redraw task…"),
    "area.data": "Task as YAML",
    "area.pause": (a) => (a.op?.paused ? "Resume task" : "Pause task"),
    "mark.move": "Move marker…",
    "mark.publish": "Publish to TAK",
    "selection.delete": () => {
      const m = W.mark(S().selectedMark);
      return m ? (isDet(m) ? "Dismiss" : "Remove marker") : "Remove task";
    },
    "alert.next": "Next alert",
  };
  function hintTitle(cmd, args = {}) {
    if (!(cmd.id in SHORT)) return title(cmd, args);
    const t = SHORT[cmd.id];
    return typeof t === "function" ? t(args) : t;
  }

  // The robot a command applies to with no explicit choice, if it may take it.
  function defaultRobot(cmd, s = S()) {
    if (cmd.askRobot) return null;
    const r = app().defaultRobot();
    if (r && (cmd.robotFilter?.(r, s) ?? true)) return r;
    return null;
  }

  // The group a command applies to with no explicit choice: the group, else
  // the scoped/selected robot.
  function defaultRobots(cmd, args, s = S()) {
    const ok = (r) => cmd.robotFilter?.(r, s, args) ?? true;
    if (s.group.size && (!args.robot || s.group.has(args.robot.id))) {
      const g = [...s.group].map(W.robot).filter(ok);
      if (g.length) return g;
    }
    if (args.robot && ok(args.robot)) return [args.robot];
    return null;
  }

  // Runs a command, gathering what it needs first (see the needs list at
  // the top), then confirmation.
  function execute(cmd, scope = {}, opts = {}) {
    const s = S();
    if (!exists(cmd, s)) return;
    const avail = cmd.available?.(s) ?? true;
    if (avail !== true) return app().toast(avail, "warn");
    const args = { ...scope };
    const needs = cmd.needs ?? [];
    if (needs.includes("op") && !args.op) {
      args.op = W.area(s.selectedArea);
      if (!args.op) return GCS.palette.askOp(cmd, args);
    }
    if (needs.includes("robot") && !args.robot) {
      args.robot = defaultRobot(cmd, s);
      if (!args.robot) return GCS.palette.askRobot(cmd, args);
    }
    if (needs.includes("robot") && cmd.robotFilter && !cmd.robotFilter(args.robot, s, args)) {
      return GCS.palette.askRobot(cmd, { ...args, robot: undefined });
    }
    // A new task with no group: draw it first, then say who's on it.
    if (cmd.shapeFirst && !args.robots && !s.group.size && !scope.robot) {
      for (const kind of ["point", "line", "polygon"]) {
        if (!needs.includes(kind) || args[kind]) continue;
        return app().pick(title(cmd, args).replace(/…$/, ""), (geom) => execute(cmd, { ...args, [kind]: geom }, opts), { kind, start: args.point });
      }
      if (needs.includes("target") && !args.target) {
        const near = args.point && W.trackableNear(args.point.x, args.point.y);
        if (!near) return GCS.palette.askTarget(cmd, args);
        args.target = near;
      }
      return GCS.palette.askRobots(cmd, args, [app().defaultRobot()].filter(Boolean));
    }
    if (needs.includes("mark") && !args.mark) {
      const sel = W.mark(s.selectedMark);
      const ok = (m) => m && (cmd.markFilter?.(m) ?? true);
      args.mark = ok(sel) ? sel : undefined;
      if (!args.mark) return GCS.palette.askMark(cmd, args);
    }
    if (needs.includes("robots") && !args.robots) {
      // The group if there is one, or a robot the palette was scoped to;
      // otherwise ask, with the selected robot ticked to start with.
      const rs = s.group.size || scope.robot ? defaultRobots(cmd, args, s) : null;
      if (!rs) return GCS.palette.askRobots(cmd, args, [app().defaultRobot()].filter(Boolean));
      args.robots = rs;
    }
    if (needs.includes("target") && !args.target) {
      // Something that moves: what's under a right-clicked point, or ask.
      const near = args.point && W.trackableNear(args.point.x, args.point.y);
      if (near) args.target = near;
      else return GCS.palette.askTarget(cmd, args);
    }
    const ok = cmd.check?.(s, args) ?? true;
    if (ok !== true) return app().toast(ok, "warn");
    for (const kind of ["point", "line", "polygon"]) {
      if (!needs.includes(kind) || args[kind]) continue;
      if (kind === "point" && cmd.pointFrom === "reticle" && s.mode === "remote") {
        args.point = app().reticlePoint();
        if (!args.point) return app().toast("The reticle isn't on the ground", "warn");
        continue;
      }
      return app().pick(
        title(cmd, args).replace(/…$/, ""),
        (geom) => execute(cmd, { ...args, [kind]: geom }, opts),
        { from: args.robot ?? args.robots?.[0], kind, start: args.point, cmdId: cmd.id },
      );
    }
    if (cmd.confirm && !opts.confirmed) {
      return GCS.palette.confirm(cmd, args, () => execute(cmd, args, { ...opts, confirmed: true }));
    }
    // Its title as it was run: a toggle's title changes once it has run.
    const ranAs = title(cmd, args);
    const out = cmd.run(args);
    if (!cmd.hidden) {
      s.recent = [{ id: cmd.id, robot: args.robot?.id }, ...s.recent.filter((x) => x.id !== cmd.id)].slice(0, 5);
    }
    if (typeof out === "string") app().toast(out);
    // History: what was run from the palette or by the assistant, newest first.
    if ((opts.via === "palette" || opts.via === "assistant") && !cmd.hidden) {
      s.history.unshift({ n: s.history.length + 1, cmd, args, via: opts.via, title: ranAs, out: typeof out === "string" ? out : null, t: W.t });
      s.history.length = Math.min(s.history.length, 100);
    }
    GCS.emit("commanded", { cmd, args });
  }

  function forKey(key, s = S()) {
    return list.find((c) => exists(c, s) && binds(c.keys, s.mode).includes(key)) ?? null;
  }
  function forButton(button, s = S()) {
    return list.find((c) => exists(c, s) && binds(c.pad, s.mode).includes(button)) ?? null;
  }

  GCS.commands = {
    list,
    get: (id) => byId.get(id),
    exists,
    title, hintTitle,
    defaultRobot,
    defaultRobots,
    execute,
    forKey,
    forButton,
    keysFor: (c, mode = S().mode) => binds(c.keys, mode),
    padFor: (c, mode = S().mode) => binds(c.pad, mode),
    run: (id, scope, opts) => execute(byId.get(id), scope, opts),
  };
})();
