# Context for agents working on SpiriGCS mockups

You're helping a creative director take over design work on these mockups.
This file is the background the code and README don't give you: what Spiri
builds, what the real system underneath will be, what's been decided and why,
and what's still open. Read [README.md](README.md) next; it describes what's
in the mockup feature by feature, and lists the open design questions.

## What this repo is

A throwaway, interactive design mockup of **SpiriGCS**, the ground control
station for Spiri Robotics' robots. It exists to try UI and workflow ideas
quickly and review them; ideas that work get ported into the real SpiriGCS
later. It is **not** the product and not its architecture:

- All data is mock. A small simulator in [js/world.js](js/world.js) stands in
  for the robots, the radio network and the sensors. Nothing talks to a real
  robot or network.
- The code is plain scripts sharing `window.GCS`, chosen because it's quick
  to change. Don't spend effort making it production-shaped.
- Optimise for showing a workflow clearly and quickly, not for polish.

Run it: `npm install && npm run dev` (Vite, http://localhost:5173).

## Who uses a GCS like this

Operators in the field, supervising **several robots at once**: a handful of
drones and fixed security cameras, sometimes alongside a ground team, and
sometimes with other operators on the same system. The model is "more ATAK
than QGroundControl": a shared tactical picture of many things, not a cockpit
for one aircraft. ATAK (the Android Team Awareness Kit) is what military and
public-safety ground teams use; their positions and reports show up here as
**TAK contacts**.

Consequences for design:

- Used outdoors, in sunlight: a **light/day theme is required**, not optional,
  alongside dark.
- **Keyboard + mouse and game controller** are both first-class inputs.
- Several operators may share the system; who controls what must be obvious.

## What Spiri builds (the real system the mockup stands in for)

- **Mu**: Spiri's drone. Runs ArduPilot (flight controller) plus a Linux
  companion computer running **SpiriOs** (Spiri's embedded Linux) with apps
  as containers, managed by **SpiriConfig**.
- **PTZ security cameras** (pan/tilt/zoom, on poles or roofs) are treated as
  **robots** too: selectable, remotable, assignable to tasks. They're
  mains-powered and wired.
- **SpiriSynq** is the data layer everything talks through (see below).
- **SpiriMav** puts a Mu's autopilot state and commands onto SpiriSynq.
- **SpiriCamera** carries camera feeds over SpiriSynq.
- **SpiriTak** bridges SpiriSynq and TAK: Spiri positions and detections go
  out to ATAK users as Cursor-on-Target, and TAK reports come in as
  detections. That's where the mockup's TAK team and published markers come
  from.
- **SpiriGateway** (in development) is a robot's firewall and bandwidth
  control for its radio link: which data leaves the robot, at what rate,
  within a bandwidth budget.
- **debug-map** (in SpiriDevelopmentKit) is an existing MapLibre map of
  everything on the network. It's the visual reference and a stand-in for
  the operator's view, not the final design. The mockup reuses its map origin
  and its world: Citadel Hill, Halifax, built from SpiriDevelopmentKit's
  Gazebo model and OpenStreetMap so it lines up with satellite imagery (see
  "The world" in the README).

## SpiriSynq, and why it matters for the UI

SpiriSynq keeps objects in sync across processes, machines and languages,
over [Zenoh](https://zenoh.io). A robot, a camera or a detection is an object
at a topic (like `mu-3/robot`). Exactly one process **owns** it; everyone
else holds a **mirror** that stays up to date. There's no central server:
peers find each other directly, so a GCS is just another peer. It can be
shipped as a desktop/tablet app (Tauri) or served from a web server to many
users.

It's designed for **mixed links**: fixed cameras on wired Ethernet, drones on
lossy, narrow radio links that come and go. What that means for design:

- **Only changed fields are sent**, each on its own. Fast-changing values
  (position, battery) can be fresh while others lag. Don't design screens
  that assume a whole consistent snapshot arrives at once.
- **Liveliness**: every owned object announces it's alive, and mirrors know
  when the owner disappears or returns. "Online / lost contact / back" is a
  real, first-class state the UI should show.
- Things can be **stale**: last known position, last seen time. The mockup's
  detections go grey 20 s after the last sighting for this reason.
- Bandwidth is a budget. Video is the expensive thing (see radios).

## Radios and the network

- Real Spiri robots link over **half-duplex mesh radios**: a radio can send
  or receive, not both at once, so every relay hop adds to the airtime and
  throughput drops with each hop. Drones relay for each other.
- **Fixed camera masts are the mesh endpoints** (wired to the network), so a
  drone's link depends on its path back to a mast.
- **Link quality is shown by colour, and must be toggleable** (it's noise
  when you don't need it). The mockup simulates hops and per-route
  throughput in [js/world.js](js/world.js) (`stepMesh`).
- Camera video travels as **H.264** over these links, so a bad link looks
  like H.264 breaking up (blocky, smearing until the next keyframe, freezes),
  not analogue static. [js/codec.js](js/codec.js) imitates that.

**Microhard radios: planned, not settled.** Spiri plans to test over mesh
radios from **Microhard** (Calgary-built), and is looking to partner with
them; no agreement exists yet. The likely test radio is the **pMDDL2460**:
2.4 and 5–6 GHz, 2×4 MIMO, point-to-point, point-to-multipoint and mesh,
Gigabit Ethernet (so Zenoh runs over it directly), >100 Mbps, about US$350
each. Be careful with claims:

- Don't describe the Microhard partnership as existing, or Microhard radios
  as what Spiri ships. Say "planned tests" or "mesh radios".
- Don't call the pMDDL2460 anti-jam or frequency-hopping; its spec doesn't
  say so. (Microhard's fDDL9324 does hop, but that's not the planned radio.)
- Real-world links will still be degraded (range, interference, loss), so
  designing for poor links stays right even on a fast radio.

## Design decisions already made

Treat these as settled unless the person you're working with reopens them.

- **Possess a robot.** The core interaction: select a robot and "remote into"
  it, like possessing a creature in Dungeon Keeper. The map dives onto it and
  cuts to its camera view; the map becomes a minimap.
- **Remoting gives you the camera only.** The drone keeps flying its task
  (use case: look at something while escorting a convoy). Taking the flight
  controls is a separate, confirmed step.
- **Having the camera doesn't stop it.** The robot keeps aiming its camera
  as before (a PTZ keeps scanning or watching its task) until the operator
  actually moves it; a command hands it back.
- **Aiming a camera doesn't take it off its task.** A PTZ on a watch stays
  that task's camera even pointed away; the task still counts it, deliberately:
  the operator looking around is responsible for it.
- **Everything is a command** in one registry
  ([js/commands.js](js/commands.js)). Keys, controller buttons, the command
  palette, right-click menus, hint bar and help sheet are all generated from
  it. **The command palette is the backbone.** New actions go in the
  registry, never as one-off buttons.
- **Tasks** (working name; internally `area`) are persistent commands on a
  point, line or area (watch, patrol, survey) or a moving object (follow),
  backed by a group of robots that rotate, e.g. one returns to recharge and
  another takes over. They end themselves when done or stay until removed.
- **Tasks run on a task server, in licensed packages.** Installing the
  "tactical" package gives watch, patrol, follow; "gis" gives survey (later
  WebODM integration). Each task is a live SpiriSynq object the server owns
  (`tasks/<id>`, type `<package>/<task>`). Every task has a **data view**: it
  can be read, edited, copied and pasted as YAML.
- **Several GIS sources** are expected, hence a layers panel (base map plus
  toggleable layers).
- **Contacts on camera video** use the "contact pins" design by default:
  accuracy rings on the ground, poles to height, MIL-STD-2525 symbols,
  merging, decluttering. The older "classic" style is still switchable.
- Map is **MapLibre**, camera view is **three.js**, build is **Vite + npm**.

## Stress testing and Dev toggles

The palette's **Dev** group has design-comparison toggles. "Dev: traffic
flood" fills the town with ~700 cars that the cameras detect, to test the
worst case for clutter. The contact-pin HUD declutters it (see the README);
what still doesn't scale well is listed there. Use these toggles to judge
designs under load, not just in the calm default scene.

## How to work in this repo

- Keep [README.md](README.md) current: features in "What's in it", design
  rules in "The design ideas being tested", unresolved points in
  "Open questions worth reviewing". Add new questions there instead of
  silently picking an answer.
- Mock data only. If a feature needs something the real system doesn't
  provide, note it as an assumption.
- Write UI text plainly; the terms in use are robot, task, contact,
  detection, remote/possess, observe, camera only.
- There are no tests. Check changes by running the app.

## Files

| File | What |
| --- | --- |
| [js/world.js](js/world.js) | Mock world, robots, tasks, mesh, detections, the simulator |
| [js/commands.js](js/commands.js) | The command registry |
| [js/taskdata.js](js/taskdata.js) | Tasks as YAML: data view, copy/paste, apply to the task server |
| [js/openbridge.js](js/openbridge.js), [css/openbridge.css](css/openbridge.css) | "Dev: style → OpenBridge": the OpenBridge design system's layout, components and palettes (pinned to 1.0.1, Apache-2.0) |
| [js/palette.js](js/palette.js) | Command palette |
| [js/assistant.js](js/assistant.js) | The AI tab (ELIZA standing in for an ACP agent) |
| [js/app.js](js/app.js) | State, modes, remote/possess, frame loop |
| [js/map.js](js/map.js) | MapLibre map and its overlay |
| [js/fpv.js](js/fpv.js) | three.js camera view and the classic HUD |
| [js/pins.js](js/pins.js) | Contact-pin HUD (the default) |
| [js/codec.js](js/codec.js) | H.264 link-loss look on the camera video |
| [js/ui.js](js/ui.js) | Roster, alerts, banners, hint bar, help |
| [js/input.js](js/input.js) | Keyboard, mouse, gamepad |
| [css/gcs.css](css/gcs.css) | Styles and both themes |

Related repos (Spiri's GitHub, `spiri-robotics`): SpiriSynq, SpiriTak,
SpiriCamera, SpiriMav, SpiriGateway, SpiriDevelopmentKit (debug-map). Their
docs are published at `https://spiri-robotics.github.io/<Repo>/`.
