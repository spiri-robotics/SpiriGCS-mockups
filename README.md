# SpiriGCS mockups

Design-review mockups for the multi-robot SpiriGCS: UI and workflow ideas to
try before building them for real. Everything here is mock data; nothing talks
to zenoh. What works gets ported into SpiriGCS (SpiriSynq-based, shipped with
Tauri or served to many users).

```sh
npm install
npm run dev        # http://localhost:5173
```

On NixOS without a global Node: `nix shell nixpkgs#nodejs -c npm run dev`.

Live demo: <https://spiri-robotics.github.io/SpiriGCS-mockups/>, rebuilt by
[.github/workflows/pages.yml](.github/workflows/pages.yml) on every push to
`main`.

**Two addresses.** https://spiri-robotics.github.io/SpiriGCS-mockups/ is the demo version, built from the commit named in `demo-version`. That file says `HEAD` for now, so the demo follows `main` like the other address; put a commit there to hold it still. https://spiri-robotics.github.io/SpiriGCS-mockups/next/ is the latest `main`, rebuilt on every push.

## What's in it

One page, two modes, about a minute of scripted activity.

- **Fleet view**: a MapLibre map (pitch it with R/F or right-drag) of
  **Citadel Hill, Halifax**, at debug-map's origin (the parade square), lined
  up with real satellite imagery: the hill and fort from
  SpiriDevelopmentKit's Gazebo model as low-poly terrain, and the Common,
  downtown, the waterfront and the harbour from OpenStreetMap, with real
  building footprints and heights (see "The world" below). Robots are drawn
  with a stem to the ground showing their height, a live camera thumbnail, and
  their camera footprint, and every robot shows where it's going next (route
  ahead with an arrowhead, line home, go-to target). There's a roster on the
  left with a **Robots** tab and a **Tasks** tab (it follows the selection;
  `]` switches), and an alert queue on the right.
- **Remote**: select a robot and "remote into" it (F, Enter, Y or
  double-click), like possessing a creature in Dungeon Keeper. The map dives
  onto the robot, then cuts to its camera, drawn in three.js with a HUD and
  AR markers for everything the GCS knows about. The map becomes a minimap.
  Remoting into a drone gives you **its camera only**: the sticks pan, tilt
  and zoom while the autopilot keeps flying its task (look at something while
  escorting the convoy). **Taking the flight controls** is a second, confirmed
  step (Enter / Y); M / Y hands the flying back and you keep the camera.
  Tab/RB hops to the next robot. Esc/B lets go.
  **Having the camera doesn't stop it**: the robot keeps aiming it as before
  (a PTZ keeps scanning or watching its task, an orbiting drone keeps its
  camera on the orbit) until you actually move it: sticks, keys, a drag,
  Z. Then it holds where you put it; M (or the palette) hands it back. The
  banner says which: "aiming itself" or "you're aiming".
- **Robots of two kinds**: six Mu drones and three **PTZ security cameras**.
  Robots are shown by their full path (`sim/mu-3`, `sim/cam-mast`: the
  simulator's namespace, then the host); this README shortens them to the
  host. Tasks keep short ids (TK-1). The assistant accepts either form.
  A camera is a robot that can't move: remoting into one gives you its
  camera (as above), and flight commands show "fixed camera" as the reason
  they're disabled.
- **Tasks** are ongoing commands, persistent objects backed by a group of
  robots: a **point** (watch), a **line** (patrol), an **area** (survey) or a
  moving **object** (follow: the convoy, a TAK contact, a detected person or
  another robot, picked from a list or on the map).
  Drones take turns: one on station, the best-charged spare goes out as relief
  before the one on station runs low, and the relieved one flies home to
  charge (charging is mocked about 10x fast). Cameras in the group point at it
  when it's in range. Each command either stays *until removed* or removes
  itself *until done*. One of each kind is running at start:
  - **TK-1 Ferry watch** (point, the ferry terminal): rotates mu-3 out for
    mu-6 in the first half-minute; cam-harbour, on Cable Wharf, points at it.
  - **TK-2 Citadel perimeter** (closed line round the glacis): mu-2
    patrols, cam-mast (on the Citadel's signal mast) follows it.
  - **TK-3 Common N** (area, the Common's north fields): mu-1 flies the
    lanes; it's *until done*, so it
    finishes and removes itself about 3½ minutes in.
  - **TK-4 Convoy escort** (follow): mu-4 stays behind the convoy, which
    loops downtown streets between the hill and the harbour.
- **Editing tasks**: select a task and drag its handles: vertices move,
  midpoints add a vertex, right-click deletes one. Shift+E redraws it (or
  moves a watch point, or picks something else to follow) for controller
  users. Shift+Z pauses and resumes. A new task is drawn first and can be
  created with no robots and staffed later (spares mu-7 and mu-8 are on the
  pad). Clicking a patrol line's first point closes it into a perimeter.
- **Task packages**: tasks run on a task server, not in the GCS, and come
  in licensed packages: **Tactical** (watch, patrol, follow) and **GIS**
  (survey; later WebODM mapping). A task's type is `<package>/<task>`, like
  `tactical/watch`. "Dev: GIS task package" uninstalls it: Survey greys out
  saying why, and running surveys stop with "No runner" and their robots
  holding, until it's back. (Mocked: the server is the simulator.)
- **Tasks as data (YAML)**: every task is a live SpiriSynq object at
  `tasks/<id>`, owned by the task server. Y, the `{}` on a task card, or
  the palette opens its **data view**: the object as YAML, with `spec`
  (what's asked for: name, where, robots, altitude, relief threshold, when
  it ends, paused) and a read-only `status`. It updates live and follows the
  selected task until you type; then live updates pause, Ctrl+Enter applies
  the spec, Esc reverts. If the task changes on the server while you edit,
  it says so. Mistakes are explained ("no robot mu-99", "lat and lon
  swapped?"). Coordinates are `[lon, lat]`.
- **Copy and paste tasks**: Ctrl+C with a task selected copies its YAML;
  Ctrl+V on the map makes new tasks from it ("Copy every task" gives one
  document per task, separated by `---`). Pasted tasks bring their shape and
  settings, not robots already busy on another task: those are left out and
  listed. "New task from YAML…" opens an empty editor.
- **Filtering the Robots and Tasks lists**: a box at the top of each.
  Every word typed must match something about the item, and each side
  knows the other: `mu-3` in Tasks finds the tasks sim/mu-3 is on, `TK-1`
  in Robots finds TK-1's robots. Kind, mode, status and who controls it
  match too (`camera`, `patrol`, `paused`, `HAWK-2`). A word ending in a
  number won't match more digits, so TK-1 doesn't find TK-12. **Show a
  robot's tasks** and **Show a task's robots** (palette, right-click) fill
  the box in for you. Esc clears it; a second Esc leaves it. While the open
  list is filtered, the map dims everything else: filtering tasks keeps
  their robots lit, filtering robots keeps their tasks lit.
- **History** (a roster tab, a rail icon in OpenBridge): the commands you
  ran from the palette (or the assistant ran), newest first, with when, what came back, and **Run
  again** with the same choices.
- **Assistant** (the "AI" tab): a chat panel where an operator would talk to
  an AI agent, over ACP (the Agent Client Protocol) with the command registry
  as its tools. Mocked with ELIZA, which reflects what you say back, except
  for a few phrases that run a **view-only** command through the registry
  ("where is mu-3?", "show me TK-2", "what does cam-mast see?", "show TK-1
  as YAML", "what's wrong?"). A command it runs shows in the chat as a card,
  as in History, and in History marked "by the assistant". The Examples menu
  fills the box with things to try. View-only commands are the ones a real
  agent might run without asking; anything that changes robots, tasks or
  alerts would need the operator's say-so.
- **Detection snapshots**: each detection keeps a 96 px picture from the
  camera that saw it, turned and zoomed onto the person's bounding box (not
  the robot's view at the time). It shows in the alert, on the Points card,
  and on the map when the detection is selected, and goes with it if it's
  published to TAK. When something is in the way (trees, a building, the
  hill) the picture would be one flat colour, so it's replaced by a grey
  outline of what was detected, captioned "No clear view".
- **Points**: markers you drop (published to TAK) and detections are
  selectable, in a roster tab and on the map: remove or move a marker,
  dismiss a detection or publish it to TAK, Delete removes whatever is
  selected. Fleet hold pauses every task, and fleet resume picks them up.
- **Mesh network**: every drone carries a half-duplex mesh radio; the PTZ
  masts are the wired endpoints. Links are coloured by quality, thicker
  when more routes use them; the selected drone's route is labelled per hop
  with an end-to-end Mb/s estimate (each relay costs airtime again). All
  numbers are made up.
- **Layers** (Alt+L, top right): a quiet map to begin with: only tasks,
  mesh links, drones, fixed cameras, TAK contacts, people detected, vehicles
  detected and 3D buildings and trees are on; everything else is a toggle away. Base map source plus
  toggles for tasks,
  routes, trails, camera footprints and thumbnails, mesh links, drones,
  fixed cameras, robot labels (off leaves just the arrows), task labels
  (off leaves the icon), detection labels (off leaves the diamonds), markers,
  people detected, vehicles detected (three separate toggles, so you can
  look at only people or only cars), TAK and 3D buildings. Each toggle is a
  command too (palette Map tab). Detections and markers are drawn over the
  robots and their thumbnails, so a drone overhead doesn't cover what it
  found. Hiding drones or cameras puts a note on the map ("6 drones
  hidden"); the selected robot always shows. **J** hides or shows every
  label at once (robot labels, thumbnails, task labels, detection labels),
  for a busy map seen from far out.
- **Day and dark themes** (Shift+D, top bar). Day is dark-on-light for
  sunlight: near-black text, accents darkened to at least 4.5:1 on white,
  opaque panels, bolder type, a light map. Camera-view overlays stay dark.
- **Two HUD designs** for things in the camera picture, switched globally
  from the palette (type "hud style", group Dev): **contact pins** (the newer
  design: accuracy rings on the ground, poles up to each contact's height,
  MIL-STD-2525 symbols via milsymbol, same-side merging, labels kept apart
  and clear of the HUD, edge chevrons with range and bearing) and the
  **classic** brackets and arrows. Instruments are the same in both. In the
  pins design a teammate's disc carries their role letter, as on the map,
  on its team-coloured ring and pole.
- **Two robot colour schemes** to compare (palette, "robot colours", group
  Dev): **one colour, numbered** (the default now) or a colour per robot, as it
  began. One colour, numbered: every
  drone one colour and every fixed camera another (a dark blue), with its
  number from the Robots list
  written on its arrow (a little bigger, to hold it). Routes, trails and
  footprints follow, and the number box in the Robots list matches the
  arrow. Remembered between visits.
- **A task's badge** is its name, who's on it and its status in a dark panel.
  With Task labels off, which is how the map opens, it is just the kind drawn
  as a symbol with a white halo, like the contacts: a ring for a watch, two
  arrows for a patrol, a grid for a survey, a wave for a follow. The halo is
  dark rather than white: mint and amber are both light, so a white one left
  the shape with nothing to sit against. It was the
  same panel with the words taken out, which read as a black square with
  something small in it. **Mint means a robot is on it and amber means
  nothing is**, both from the colour panel (`taskCovered`, `taskOpen`; jade
  and gold, chosen for the scheme rather than the two constants they
  inherited, which sat a hair off the robot turquoise and the battery
  orange). The
  symbol for an area task sits on its northern edge rather than in the
  middle of the ground it covers (stable however the map is turned, unlike
  "whichever edge is at the top of the screen"). The
  shape on the ground takes the same two colours; on the light map it uses a
  dimmed version of each so it reads against the ground, rather than a second
  pair kept by hand.
- **The hint bar fits the window.** It used to cut hints off mid-word in a
  narrow window. The hints are in order of importance, so the ones that
  don't fit are dropped from the end and the bar says how many ("? 3
  more"), with the key that shows them all. Its wording is short and
  leaves out names ("Peek camera", "Remote in", "Pause task"): what's
  selected is in view on the map, and the names were what made the hints
  not fit. The palette and menus keep the full titles (`SHORT` in
  [js/commands.js](js/commands.js)). The palette's two hints say what each
  is, "All commands" and "Actions for this", and the second only shows with
  something selected. "Click select" and "Right-click
  actions" are on the controls sheet only: the first needs no telling and
  the second repeated the "Actions…" hint.
- **Contacts and detections are military map symbols** (MIL-STD-2525, drawn
  by milsymbol), the same on the map as in the camera view's contact pins,
  so a thing looks the same in both: the **convoy** a friendly ground vehicle
  with the standard's direction-of-movement arrow for the way it's driving,
  a **detected person** unknown-on-the-ground and a **detected vehicle** an
  unknown civilian vehicle (faded once stale). The codes are `GCS.MIL` in
  [js/map.js](js/map.js). A person carries **a small figure inside the
  frame**, which the standard has no icon for: its unknown frame is the same
  empty quatrefoil whatever was seen, so a person read as nothing more than
  something unknown. The frame itself is untouched, and the figure is the
  one path `GCS.map.FIGURE`, stamped on the map and injected into the
  camera-view symbol so both match. They're drawn over the robots so an escort
  overhead doesn't hide what it escorts, and a follow task's badge sits
  just below whatever it follows. Names are bold white and **stack** where
  two would land on each other; people on the same spot share one symbol
  with a **count** on its corner. (On the way here the convoy was a box
  with a cross, then a little truck.) Robots keep their numbered arrows.
- **The TAK team are circles in their team's colour carrying the member's
  role letter**, on the map and in the camera view, which is how ATAK draws
  other TAK users: the ATAK user manual says a TAK user shows as a circle
  in their team colour with lettering inside for their role, TL for team
  lead, HQ, S for sniper, + for medic, FO for forward observer, R for a
  radio operator, K9, and nothing for a plain team member. A unit frame
  from MIL-STD-2525 would instead say what kind of unit they are, which we
  don't know. VIPER-1 is a team lead and VIPER-2 a forward observer in the
  simulator, so there is something to read. **Blue says whose a thing is**: our
  robots keep the drone colour because we fly them, and everything arriving
  over the TAK bridge, the team and the convoy, takes the palette's TAK
  blue, which also tints the friendly symbols away from the standard's light
  blue. ATAK colours a teammate's circle by their team; with one team in the
  simulator there is nothing to tell apart, and this way the colour panel
  reaches it. (On the way here they were
  dots, then figures, then the friendly ground unit symbol.) **Camera footprints**
  all have an edge in a darker shade of their fill, a drone's as clearly as
  a fixed camera's. A **fixed camera's footprint** is what it can see of
  the ground: a fan across its field of view, cut short where the hill or a
  building as tall as the camera is in the way, so a pole camera among
  buildings gets a ragged fan down the streets (it was a clean wedge
  through the walls). Building heights need the roof grid that comes with
  flying over buildings; without it only the hill blocks.
- **What an icon says** (either scheme): its **outline** is for what an
  operator may need to act on: flown by hand, returning, or free (holding
  with no task). A robot doing a task has none; the task's shape on the map
  already says which. "Dev: outlines" switches to the other way to compare:
  a colour for every mode (patrol or survey, follow, orbit or track too).
  None when landed. A fixed camera is a disc with a view cone towards
  where it's looking (it was a box that read as a tilted square). Every
  icon has one thin black line round the outside; a coloured outline sits
  straight against the fill, inside that line. A **small dot** tucked behind it, turning
  with it, appears only when something's wrong (orange warning, red
  critical: a low battery, say). The **selected** robot has a soft
  white glow behind its icon, the one colour that means nothing else here.
  Its number box in the Robots list glows the same way, however it was
  selected (a click, Tab).
  Clicking a robot shows its details on the map (label, route, mesh route);
  a click on empty map puts those away but leaves it selected, glow and
  all, so commands still go to it; a click on a robot that only has its
  glow brings its details back, and a click on one showing its details
  lets go of it. A click on the selected task, marker, detection or contact
  lets go of it the same way. The mode colours were moved further apart (the
  green and blue were close).
- **Map colours by role** (palette, "colours", group Dev): one palette holds
  every colour on the map that carries a meaning (icon, landed, the five
  mode outlines, the two problem dots, detections, markers, TAK, the
  selection glow; `GCS.colors` in [js/util.js](js/util.js)). The panel
  has a picker for each, changes show at once, and the values can be copied
  out. Two palettes to start from: **Atomic** (the default: turquoise,
  avocado, lavender, flamingo, burnt orange, vermilion, cream) and
  **Before**. In Atomic "returning" (lavender) and "warning" (burnt
  orange) are well apart, as are markers (plum) and "flown by hand"
  (flamingo).
- **Traffic flood** (palette, "traffic flood", group Dev): the worst case for
  clutter. About 700 cars: traffic both ways on every street (stop-and-go)
  and cars parked along the downtown curbs. They're only *known* the way people
  are: a camera has to see one, then it becomes a Vehicle detection with an
  alert and a snapshot, tracks while in view, and greys out a minute after
  the last sighting, leaving the map after thirty (`DET_FADE`, `DET_EXPIRE`
  in [js/world.js](js/world.js); it was 20 s to grey out and they never
  left). ~100 in the first 10 s,
  ~450 after two minutes. Remembered between visits.
  What the contact-pin HUD does about it (constants at the top of
  [js/pins.js](js/pins.js)): out of shot, contacts of one side within ~30°
  of bearing share one chevron ("23 unknown, 440–520 m, 65° left"); stale
  detections get no chevron, ring or label, just a dim icon; in shot only
  the 8 nearest unknowns are labelled, and a label with no clear spot is
  dropped rather than overlapped (hostiles always get one). Vehicle
  detection toasts come as one per burst ("14 vehicles detected").
- **Contacts are clickable**: the convoy and TAK team members. Click selects
  (a white ring), right-click or `.` opens the palette on it: follow it with
  UAVs, or keep it centred on the map.
- **Video over a bad link** looks like H.264, not analogue static
  ([js/codec.js](js/codec.js)): soft and blocky at low bitrate, lost slices
  concealed from the last frame and smearing with stale motion (sometimes
  green/pink), damage bleeding into neighbours, everything snapping clean on
  the next keyframe (2 s), stutters on a very bad link. The HUD stays clean.
- **A robot's status follows its problems, not the alert list.** Its
  warning or critical state (the outline on the map, the dot in the list)
  used to last until someone acknowledged the alert, so after two minutes
  five of the six drones were flagged for good. Now an unacknowledged alert
  counts only while its problem is still going on (battery still low, link
  still weak); the alert itself stays in the list until acknowledged. Over
  fifteen simulated minutes that's between none and three drones flagged
  at a time, each with a live problem.
- **Right-click an alert** for its actions, as on the map: the detection,
  task, robot or place it's about.
- **The cursor** shows what a click would do on the map: a pointer over a
  robot or task, a crosshair while picking a point, line or area.
- **Things a first-time user misread**, fixed: the map's compass button
  (under zoom in and out) now switches between flat and tilted, where
  before it only went flat and there was no button back to 3D; the
  thermal view is labelled with its palette, "THERMAL · WHITE HOT" (it
  was taken for a black-and-white picture, and at the time it was one:
  it is now painted from how warm each surface is, `HEAT` in `js/fpv.js`,
  with white hot, black hot and ironbow on Shift+I; only `sim/mu-7` and
  `sim/mu-8` carry it, `thermal: true` in `js/world.js`, and theirs finds
  people on a glimpse the daylight camera cannot use, `W.bodyView`); a fixed camera's MAST gauge is now "HEIGHT ·
  FIXED MAST" (it read as a control beside ZOOM); and a click outside the Layers box closes it; beyond the edge of the
  map data is black, not more land-coloured ground.
- **Sensors on the trail** (snow world; palette "Scenario: sensors on the
  trail", or `?world=snow&scenario=sensor-trip`). Seven ground sensors on the
  ways in to camp, six seismic and one acoustic, drawn as small diamonds
  that ring for 20 s when tripped: an inner ring a couple of hundred metres
  out (the trail each way, the wood's edge to the north, open ground to
  the south) and strings further out on the trail. The standing order is that a trip nobody
  can account for sends the nearest free aircraft to look, without asking;
  the operator is asked about what it finds, with the picture. Three beats:
  the ground team walks past a sensor and is matched on TAK, so nothing is
  sent; a moose trips one at the wood's edge, an aircraft looks, and one
  click stands it down and quiets that sensor for five minutes; then two
  people come up the trail from the east, a second sensor trips, the two
  trips give a direction and speed and the look leans that way, and the
  operator chooses "Follow and report" or "Ours · stand down". Fifteen
  seconds into the follow one of the two slips off the trail into Burn
  woods while the aircraft stays on the other, and nobody notices for 45
  seconds. Then a card says "Only one of them now", with where the other
  was last seen and how far they could have got (up to 150 m, any
  direction), and offers "Send 3 Tau to search" or "I'll send them
  myself". The free Tau search outward, all round, from the last
  sighting; more can be added from the search's card, and Shift+D leans
  it if somebody knows which way. Whichever finds the second person,
  standing still by a tree, puts the picture up with "Follow with
  tau-n"; the rest go home, and the result card closes it forty seconds
  later. In a headless replay the moose's picture came 20 s after the
  trip, the pair's 30 s after the first trip, and the one who slipped
  away was found 54 s after the search was sent; the whole story ran a
  little over four minutes. The sensors, what they "hear", and the
  TAK report are all mock: Spiri does not make ground sensors, and this
  assumes some third-party sensor that reports a position, a kind and a
  time onto the network.
- **A camp at the command post** (snow world). Where there was a pad and a
  mast in empty snow there is now what a small winter position has: a
  command post tent by the mast, two sleeping tents and a warming tent,
  two trucks and a tracked carrier parked beside the trail, a generator
  and a fuel point set apart from the tents, stores, and a charging and
  spares point by the pad. They are boxes, as the town's buildings are, so
  they block sight and radio and are flown over. In thermal the tents are
  a little warm, the vehicles warmer, the generator the hottest thing in
  camp and the stores as cold as the ground. Each is named on the map when
  you are close; from further out it says "Camp". A sentry (SENTRY-1, on
  TAK) walks a short beat where the trail comes in from the east. All of
  it is invented, from general knowledge of field camps and not from
  anything this audience has told us.
- **The peek window can show thermal.** With a peek open on the map, I
  switches its camera as it does in the full view (daylight, thermal,
  plant health, whichever the aircraft carries), Shift+I changes the
  thermal palette, and the window's title says which it is showing
  ("THERMAL · IRONBOW"). The choice is the same one the full view uses, so
  it is forgotten when you leave a remote view, and an aircraft without
  thermal peeks in daylight.
- **People seen together are one mark with a number.** On the map, person
  detections within 12 m of each other draw as one yellow symbol with the
  count on a badge ("2"), and the label says "2 people". It counts
  companions whose own marks are hidden, which is the usual case: with the
  people layer off, only the one being followed is drawn. The camera view's
  contact pins already merged and counted.
- **Other operators**: HAWK-2 is flying mu-5 by hand along the waterfront. Remoting into mu-5 *observes*
  it with the controls locked; Enter/Y asks HAWK-2 to hand it over.
- **TAK**: a ground team and a convoy show as friendly contacts. Detections
  and dropped markers are what would go back to TAK.

## The world

Citadel Hill, Halifax, built by [tools/build-citadel.py](tools/build-citadel.py)
into [js/citadel-data.js](js/citadel-data.js) (generated; don't edit):

- **The hill and fort** are SpiriDevelopmentKit's Gazebo model
  (`gazebo/gz/models/citadel_hill`), placed with the citadel-hill world's
  pose (fitted to OpenStreetMap to within 2 m). Only its ground is kept:
  grass, the gravel parade and ramparts, roads, paths and the retaining
  walls, as flat-shaded triangles, plus a 2.5 m height grid. The Cavalier,
  the ravelins' buildings and the rest are OSM footprints.
- **Everything else** is OpenStreetMap (© OpenStreetMap contributors,
  ODbL), cached in [tools/osm-citadel.json](tools/osm-citadel.json): streets,
  parks, pitches, the harbour and piers, and about 1,200 buildings extruded
  from their `height` / `building:levels`, using `building:part`s
  (`min_height`, `min_level`) where a building is mapped in parts. Roofs are
  flat; untagged buildings get 7–14 m. Trees are scattered through parks,
  gardens and cemeteries, and along the Common's edges (OSM doesn't map them
  one by one here).
- **Heights**: z is metres above the streets at the foot of the hill. The
  hill rises to 19 m on the parade and 27 m on the ramparts; the town is
  flat (the real one slopes down to the harbour). A robot's altitude is
  height above the ground under it, as it would report, and drones follow
  the terrain smoothly. The map uses MapLibre terrain made from the same
  grid (tiles generated in the browser), with hillshade; the camera view
  draws the hill's triangles. Radio links are blocked by the hill and by
  buildings taller than the line between the radios.
- **A camera only detects what it can see.** A detection needs a clear
  line from the camera to the person or vehicle, past the buildings and
  trees (`W.clearView` in [js/world.js](js/world.js)); being within range
  isn't enough. It used to go by distance alone, so a drone would "detect"
  someone on the far side of a building and the snapshot showed the wall.
- **Drones fly over buildings, not through them.** A drone climbs to pass
  10 m over any roof under it or on its track, starting early enough to get
  there at 6 m/s, and comes back down to its set height once past (so its
  height above ground reads higher while it's over a tower). It doesn't
  route round anything. This assumes a drone knows building heights; the
  mockup uses the map's (constants by `W.clearZ` in
  [js/world.js](js/world.js)).
- Home (the pad) is on the parade square, where the Gazebo sim spawns
  robots.

To rebuild: `python3 tools/build-citadel.py` (standard library only; it
reads the Gazebo model from `../SpiriDevelopmentKit`, and re-fetches from
Overpass if the cache is deleted).

## OpenBridge style

The UI is styled with OpenBridge by default ("Dev: style → SpiriGCS
mockup" in the palette, or `?look=gcs` in the URL, goes back to the
mockup's original style; `?theme=dark` or `?theme=day` sets the theme). It restyles the UI with
[OpenBridge](https://www.openbridge.no/), the open maritime design system,
to see how the GCS would look in it. [css/openbridge.css](css/openbridge.css)
maps the mockup's colours onto OpenBridge's tokens: our day theme uses its
"day" palette, dark uses "dusk". It also uses Noto Sans, OpenBridge's
"normal" buttons and blue "selected" fill, its alert colours and 4 px alert
edge, and a 48 px top bar. The map, robot colours and camera HUD are unchanged.

It also lays the app out as an OpenBridge app, using OpenBridge's own web
components ([js/openbridge.js](js/openbridge.js)):

- **Top bar** (`obc-top-bar`): menu button, app icon and title, a Commands
  button for the palette (with its binding), the operators, which input the
  hints follow, the alert button, dimming, user and the mission clock. No
  page name: it's one page, and a name that changed with the panel shifted
  the whole bar.
- **Rail and one panel**: an icon-only navigation menu down the left
  (Robots, Tasks, Points, Map layers; Controls) opens the roster's panels
  docked beside it, in place of the tab row. Clicking the open panel's
  icon closes it. Dragging a robot card over an icon opens that panel.
- **Menu** (the ☰ button): Alerts, Commands, Controls, controller hints and
  the style switch.
- **Alerts** move behind the top bar's **alert button** (count, colour of
  the worst unacknowledged alert, flashing for alarms and warnings) and open
  OpenBridge's **alert menu** (Unacked / Active tabs, ACK per alert, ACK
  visible). The mockup's always-visible alert panel is hidden.
- **Brilliance menu** from the dimming button: all four palettes (bright,
  day, dusk, night) and a brightness slider you drag (the component's
  default shows the slider for display only and steps it with buttons, which
  read as a slider that didn't work). A page can't set screen
  brightness, so a black veil stands in. In night, the map and camera are
  dimmed and warmed (an approximation; they keep their own colours).
- `?palette=night` and `?panel=nav|alerts|dim` in the URL set the palette
  or open a flyout.

The tokens and components come from `@oicl/openbridge-webcomponents`, pinned
to **1.0.1**, the last Apache-2.0 release. From 2.0.0 each release is
AGPL-3.0 for its first 180 days and Apache-2.0 after that.

In the panels, colour is kept for meaning, as OpenBridge asks: cards and
robot chips are neutral, a robot's colour is a small number badge or dot,
the only coloured card edge is an unstaffed task (warning), task kinds are
OpenBridge icons, a selected card's contents all turn white, nothing is
under 12 px, and the panel is 320 px wide to fit. `?panel=robots|tasks|points`
opens a panel.

Not yet OpenBridge: the palette, data view, hint bar and map controls are
the mockup's own, restyled; chips and many controls are still under its
48 px touch target; the map and HUD keep the mockup's colours, including the
green tasks (most visible in night). The YAML colours stay as they are.

## The design ideas being tested

1. **Everything is a command** ([js/commands.js](js/commands.js)). Keyboard
   keys, controller buttons, the palette, right-click menus, the hint bar and
   the controls sheet (`?`) are all generated from one registry, so they can't
   drift apart. Continuous controls (sticks, WASD) are axes and are not
   commands.
2. **The palette is the backbone** (Ctrl+K, `/`, or Menu on a pad). It can be
   *scoped* to a robot, a task or a map point: right-click, `.` or X
   opens it on whatever is selected. It asks for missing arguments (which
   robot? which robots? which task?), and pick mode asks for a point,
   line or area on the map. On a controller, where you can't type, tabs,
   scopes and recents do the job.
3. **Disabled commands explain themselves** instead of disappearing:
   "HAWK-2 has control of mu-5", "cam-mast is a fixed camera".
4. **Two input modalities, one set of bindings.** The hint bar and palette
   show the glyphs of whichever device was used last; the button in the top
   right previews the other one.
5. **Making tasks and staffing them.** The Tasks tab has Watch / Patrol /
   Survey / Follow buttons; right-clicking the map offers all four (a patrol
   or survey starts its outline where you clicked); Shift+W/P/S/F too. You
   draw it, then tick its UAVs (or use the group, if you've built one with
   Shift+click or X). On each task card, "+ Assign UAVs" adds more, × on a
   chip takes one off, and you can drag a robot card onto a task (hover the
   Tasks tab while dragging to switch to it).
6. **Telling a robot directly what to do takes it off its task**
   ("mu-6: holding (left TK-1)"). Remoting into one only borrows it: it
   rejoins when you let go.
7. **Aiming a camera doesn't take it off its task.** A PTZ camera on a
   watch or patrol stays that task's camera while you aim it, even pointed
   away from what it's meant to watch. The task still counts it, doesn't
   flag the gap, and nothing else covers for it. This is deliberate: an
   operator looking around with a task camera is still responsible for it.
   Hand the camera back (M) or let go and it goes back to watching its task.

## Open questions worth reviewing

- OpenBridge: is it the right base for a design system for SpiriGCS?
  It's built for ship bridges: calm, mostly grey, one blue, strict alert
  colours, and day/dusk/night palettes (night is amber on black, not tried
  here). Its alert colours and its 2.x licence terms are worth checking
  before committing to it.
- The map dims what the open list's filter leaves out. Should it also
  hide it, or fit the view to what's left? Only the open list's filter
  counts: a filter left on the other tab doesn't dim anything.
- The assistant: what may an AI agent do on its own, and what must it ask
  for? ACP lets an agent ask permission per tool call; which commands
  (if any) should run without asking?
- OpenBridge puts alerts behind a top-bar button and menu; the mockup kept
  them in an always-visible panel. Which suits supervising many robots?
- Robot colours fight OpenBridge's palettes, worst in night. What tells
  robots apart instead: numbers, symbols, its categorical colours? The
  per-robot colours also collide with status (mu-3 is orange, so is
  "warning"; mu-6 is pink, so is "flown by hand"), and a pink or red-edged
  friendly drone may read wrongly to people used to military map colours.
  "Dev: robot colours" tries one answer. With one colour, every route and
  trail is the same colour too: is that a loss? Does an operator need to see at a glance whether
  a robot is patrolling, surveying, orbiting or tracking, or only the
  exceptions (by hand, returning, free)? "Dev: outlines" shows both.

- Should a direct command on a robot that's on a task detach it (the current
  behaviour), be refused, or ask first?
- How should a controller user build a multi-robot group? Today it's the
  palette's tick list; a radial menu or hold-to-multiselect could be better.
- Alerts that a task already handles (low battery while relief is
  on its way) are kept quiet. Is that too quiet?
- A robot's status now clears when its problem does, without anyone
  acknowledging the alert. Should something still mark "this one had a
  problem you haven't looked at"?
- Should Space (next alert) while remoting drop you back to the fleet view,
  as it does now, or hop you straight into the robot that raised it?
- "Task" is a working name for any ongoing command (internally still
  `area`). Is there a better word: job, order, standing order?
- Should the camera-only level also work on a drone someone else is
  flying (a payload operator role), instead of observe-only?
- Day theme: is 4.5:1 enough outdoors, or should field builds go to 7:1
  (WCAG AAA) everywhere? And a night mode (dim, red, NVG-safe) for dark ops?
- What does "observe" mean with several operators: a separate role, or
  everyone can observe everything?
- The hill gives height a real meaning: a drone at "40 m" is 40 m above the
  glacis but 60 m above the street. Should robots show height above ground,
  above home, or above sea level, and should the map say which?
- Drones climb over buildings in their way, from the map's building
  heights. Will a real Mu know them (map data, its own sensing), and should
  it go over or round? Following the convoy downtown takes a drone from
  35 m up to 80 m over the towers and back. Should the operator be told why
  it climbed?
- Detections need a clear line of sight now. In the simulator two of the
  three people are found; the third walks a stretch no camera has a clear
  line to and no drone finds them in 15 minutes. Should a
  drone that is near someone it can't see change height or position to
  look, and should the map show where the cameras can't see?
- A person in the 3D world is 1.72 m with shoulders wider than the waist, a
  torso narrower front to back than across, and two legs, turned to face
  the way they are walking. It was a 1.35 m cylinder with a ball on top,
  which read as a post rather than a person at any distance.
- The three people walk a street each (the longest road near where each
  one started, turning round at the ends, 1.1 to 1.5 m/s) rather than
  drifting on the spot, so a follow task has something to follow and a
  camera gets a second look at someone. They keep to one pavement, half
  the street's own width plus a stride from the centreline. Should any of
  them go indoors, or cross between streets?
- **A following drone can circle its subject** instead of trailing it. The
  control is in the camera view, where you are watching the subject, not on
  the map, where the icon already says what is going on. **Shift+O**, in
  the full camera view or the peek window in the corner; plain O stays
  orbit a point, since one key should mean one thing: the camera then gets every
  side of someone rather than the one the drone happens to sit on. It
  rides a 30 m circle, aiming at a point a little ahead of where it
  already is, the way the fixed-point orbit does. Round a walking person
  that is a circle; round the convoy it is a weave, because a drone that
  flies at 15 m/s has little margin over a vehicle doing 10.
- **The camera view draws a ring around what it is following**, a broken
  white circle on the contact itself, so the picture says what it is
  holding on to rather than leaving you to work it out from whatever stays
  in the middle of the frame. It survives a merge: if the subject is in a
  group of contacts drawn as one, the group carries the ring. The peek
  window in the corner has no HUD of its own, so it gets the ring on its
  own, sized by how far off the subject is, along with the symbols
  themselves: no labels, no merging, just what is where, each standing
  above its subject on a short stem so it never covers the thing you are
  watching.
- **In the camera view a detection is drawn as what it is, not as a framed
  symbol.** 2525's frame carries affiliation (a blue rectangle for
  friendly, a red diamond for hostile, a yellow quatrefoil for unknown) and
  the icon inside carries type; for a camera detection the affiliation is
  always "unknown", so the frame says nothing you don't know, and at pin
  size it is all you can see, a rounded box with a speck in it that reads
  as a tick box. The colour carries affiliation there and the silhouette
  carries the type: the same figure the map stamps, and a plan view of a
  car for a vehicle. The map keeps the full symbols, where friendly
  aircraft, TAK contacts and detections sit side by side. The ring goes round the subject
  itself, not round the marker standing above it on its pole.
- **A subject that nobody can see is a circle, not a point.** After
  `LOST_AFTER` (25 s) with no sighting, a followed detection draws a dashed
  circle around the last place it was seen, growing at walking pace
  (`LOST_SPEED`, 1.4 m/s) up to `LOST_MAX` (400 m), and its label says how
  long ago that was rather than who saw it. The drone stops hovering over
  the spot the subject has left and flies the band of that circle, looking
  along the ground it crosses, and raises one alert when it loses contact.
  A camera picking the subject up again collapses the circle and the follow
  resumes by itself, because the same detection is reused for the same
  subject. A person follows streets rather than spreading out as a disc, so
  the truthful search area is smaller than this circle: the road network is
  in the data if that is worth drawing properly.
- **A task with a relief on the way fills up.** Amber said "nobody is on
  this", which made a routine battery swap look like an abandoned task.
  A ring now fills round the symbol in the covered colour as the relief
  closes (and a bar along the foot of the open badge), so the three states
  read apart: covered, nobody coming, help this far away. `W.coverProgress`
  in [js/world.js](js/world.js), 0 at dispatch and 1 on station.
- **The task colours lift on the night map.** A colour chosen to read
  against a pale map is quiet against a dark one, which is the day map's
  problem in reverse; the ground shape already dims for day, the symbol now
  lifts for night.
- **Labels on the map book their space.** A robot's card, a contact's name,
  a task's badge and the mesh readouts each placed themselves and knew
  nothing of the others, so at close zoom they landed on the same few pixels
  and smeared together, worst of all when a drone sat right over what it was
  following. They now share one register per frame: whoever draws first
  keeps its place and the next drops below it. Contacts are drawn before
  robot cards, so what you are looking for keeps its spot and the aircraft's
  card moves.
- **A drone looks like a drone.** The model was a 35 cm box with two
  crossed sticks 5 cm thick, which is a couple of pixels of nothing at the
  range one aircraft watches another from. It is now a body, four arms with
  motor pods and a rotor disc over each, which is what reads as a quad from
  the air. In the camera view an aircraft's own symbol was drawn exactly on
  it, hiding it behind its marker; the symbol now sits 26 px clear with the
  pole running up to it.
- **A marker stands clear of what it marks.** The pole puts it 44 px "up"
  along the world's vertical as that projects on screen, but looking
  straight down the vertical barely projects at all, and at the middle of
  the frame it has no direction, so the marker could land on top of the
  thing it was marking. It falls back to up the screen when the projected
  vertical is under 1.5 px.
- **A key that starts something stops it.** L points a camera at a spot
  and L takes it back (the way back had no key at all and lived in the
  command list); O stops an orbit as well as starting one, and a second
  press takes back the point picker it opens. Starting an orbit used to be a one-way
  door: the only way out was to pick a point you didn't want and then find
  another command to stop the robot.
- **A robot that lands drops to the bottom of the Robots list**, with the
  spares, instead of leaving a grey card among the ones that are working.
  Safe to do now that the badge is the robot's own number: re-ordering the
  list no longer renumbers anything.
- **The robot chooser offers the nearest first** once it knows where they
  would be going (following a contact, a task on a point), so the drone
  that can be there soonest is the first thing you see.
- **A robot's number is its own, not its place in the list.** A drone
  takes the number in its name (mu-7 is 7) and the fixed cameras count in
  a series of their own, with the colour telling the two apart. The three
  cameras used to sit between mu-6 and mu-7 in the list and push the last
  two drones to 10 and 11.
- **Daylight in the camera view has light and shade.** The fill light was
  nearly as strong as the sun, so every face of every building came back
  the same tone, and the haze started 150 m out. The sun now carries the
  picture, the haze starts at 400 m, asphalt is near the darkest thing on
  the ground and concrete near the lightest, and the dev traffic is in
  real car colours rather than one olive for every car.
- ATAK marks a teammate's circle with a diagonal line when that device has
  no GPS fix, which the mockup doesn't do: every contact's position is
  always good here. Worth showing?
- Task YAML: `where` uses short forms (`point`, `line`, `perimeter`, `area`,
  `follow`) rather than GeoJSON. Is that right for the GIS package, or should
  shapes be GeoJSON so they move between tools unchanged?
- The spec is the whole desired state: a field you delete goes back to its
  default. Is that right, or should an edit only change the fields it names?
- Editing a task while someone else does: the data view warns, and Apply
  overwrites. Should the task server refuse a stale edit instead (a version
  check)?
- Who may edit a task's YAML, and is a change through the data view logged
  differently from the same change made on the map?
- What happens to a running task when its package's licence lapses: stop
  (as mocked), finish what it's doing, or keep running and warn?
- Should the robots in a task's spec be listed by id, or should a task ask
  for a pool or for capabilities (thermal, zoom) and let the server choose?

- **One radio or two, at long range.** The mesh model is one radio
  carrying control and video together: as a link weakens the picture
  breaks up first and the route goes a little later (about three quarters
  and 0.94 of the fade-out distance). If the aircraft also keeps a
  separate narrow control link that reaches several times further than
  video, there is a long stretch where an aircraft can be commanded but
  not seen through. The mockup does not show that state. Should it, and
  what does a robot card say when it is "commandable, no picture"?

- **A report is answered by sending, not by drawing.** The report card's
  main button is "Send search": the three free aircraft the crew form
  would have suggested go to the last contact and search outward from it,
  in rings 40 m apart cut into a wedge each, looking for whoever the
  report described. No area and no form. While they fly, a prompt asks
  which way the people went: click or drag toward it and every ring is
  centred further that way, so that side is covered first and furthest
  (Backspace: all round again; Enter: done; Shift+D asks again later).
  "Plan it first" still opens the painted area below. Questions it leaves:
  - One pass goes out 520 m and then starts again from the middle. Should
    it keep widening instead, and how does the operator know when to stop?
  - Its outline on the map is a dashed circle, which reads as an edge the
    search does not really have. Should it show covered ground instead?
  - It only takes aircraft that are free. The crew form will take them off
    other tasks. Which is right for a one-click send?
  - Painting as priority ("look here first", "not here") is not built.
  - Pulling its outline about turns it into an ordinary area with lanes.
  - A task that is new and has aircraft on the way no longer warns "not
    covered" after 15 s (it waits 90 s). That is for every task.

- **The first search area is painted, not drawn or picked.** "Plan a
  search" on a report opens a red wash over a small circle (100 m) with
  the last contact in the middle, meant to be pulled out. Dragging the
  circle's edge resizes it; dragging the dot in its middle moves it;
  dragging anywhere else paints more in, or with the eraser on (E, or
  Paint / Erase in the prompt) takes ground out, with one of three brushes
  (20, 45, 90 m; keys 1 2 3 or the dots in the prompt). Backspace undoes;
  Space and drag moves the map. Starting the search leaves the map where
  it is. Questions it leaves:
  - Patches that do not touch are joined by a thin strip, because a task is
    one shape. Should each patch be its own task, or a task hold several?
  - Paint / Erase and the brush sizes are buttons in the prompt as well as
    keys, which is outside the command registry. Keep, or keys only?
  - On a controller, A paints one dab at the reticle and nothing resizes or
    moves the circle. What should the sticks do here?
  - The block picker it replaced (`pickBlocks`) is still in the code,
    unused. Should the map's own shapes come back as something to tap in?
  - Is 100 m the right size to start from, or should it depend on the
    report (how long ago, on foot or not)?
- **A sensor trip launches by itself.** In "sensors on the trail" the
  aircraft goes without being asked and the operator is asked only about
  what it finds. Open:
  - Is launching without a person in the loop acceptable to this audience,
    or should the trip offer "Send" with a short countdown? Following and
    reporting stay the operator's either way.
  - A trip is accounted for only when a TAK contact is within 30 m of the
    sensor, or the people are already being followed. A real ground team
    with a stale position would get an aircraft sent at it. How stale is
    too stale?
  - "Animal · stand down" quiets that one sensor for five minutes. Right
    length? Should it quiet only "heavy, slow" and still report footfalls?
  - A sensor arms again once nothing has been near it for 20 s. Real
    sensors do their own de-bouncing; this is invented.
  - Direction and speed come from two trips, so they are only as good as
    the sensor spacing (about 40 m here) and assume one group on one path.
  - The look is a 160 m outward search by one aircraft. One nearest free
    aircraft, or one daylight and one thermal?
  - The question card sits in the middle of the screen, over the map and
    the alert toasts, so the sensors and the aircraft are hidden while you
    answer. The same is true of the lost-pair cards.
  - With two people one behind the other the picture can show what looks
    like one, under a title that says two.
  - Nothing here uses the command registry for the answers: they are
    buttons on a card.
- **How long a pop-up message stays.** The messages at the foot of the
  screen all lasted 2.8 s whatever they said. Now: 2.5 s plus 60 ms a
  character, at least 6 s for a warning and 9 s for a critical one, never
  more than 12 s, and no more than five up at once. A sensor trip's
  message stays about 9 to 10 s. The numbers are a guess at reading
  speed. Should a warning stay until clicked instead? Should they be
  clickable at all (they are not: clicks pass through to the map)?
- **Aircraft added to a search under way.** Assigning more aircraft to an
  outward search (a sensor look, or "Send search") now cuts the rings
  again, one wedge each, and they go; taking one off does the same in
  reverse. Before, the search kept the number it started with and anything
  added later sat on the pad as a spare, which read as "I assigned it and
  nothing happened". Still true of a drawn or painted survey that has
  started: its blocks are not re-cut (so that flown ground stays flown),
  and an aircraft added late is a spare until a block comes free. Should
  those re-cut too, or should the card at least say "spare" plainly?
- **After one slips away.** Two earlier versions were found in half a
  minute and did not read as a search: running across the open, and
  standing under a tree close by. Aircraft at 35 m/s are there before
  anybody can get far, the woods are thin, and a tree hides a person
  only from straight above (the camera looks under it from the side).
  What makes it a search is the 45 s nobody was watching. Open: is 45 s
  believable, when the mark on the map said "2" and then did not? Should
  the GCS say "one of the two is no longer in view" by itself after a
  few seconds, and offer the search then? If the operator sends nothing,
  the story waits five minutes and ends "one followed, one lost". The
  snow world flies Tau only (Caroline, 18 Dec 2026).
- **The camp is a guess.** What is in it, how far apart, and where the
  sensors sit came from general knowledge. Somebody who has set one up
  should say what is wrong: what a detachment of this size really brings,
  where the vehicles and the generator go, how far out the sensors are
  laid and in what pattern, and whether aircraft would launch from inside
  the camp at all.
  - Nobody is in the camp except the sentry. People walking between tents
    would be warm bodies the mast camera reports all day; how should our
    own people in our own camp be kept from raising detections?
  - The two people walk up the trail straight into camp, and nothing
    happens when they arrive.
- **Counting people on one mark.** 12 m is a guess. Two people further
  apart are two marks, a crowd is one mark with a large number, and the
  count is of who was seen lately, not of who is there. Animals and
  vehicles are not counted this way.

## Layout

| File | What |
| --- | --- |
| [js/world.js](js/world.js) | Mock world, robots, area-command logic, the simulator |
| [js/citadel-data.js](js/citadel-data.js) | Citadel Hill: Gazebo hill + OSM (generated by [tools/build-citadel.py](tools/build-citadel.py)) |
| [js/commands.js](js/commands.js) | The command registry and argument resolution |
| [js/taskdata.js](js/taskdata.js) | Tasks as YAML: data view, validate/apply, copy and paste |
| [js/assistant.js](js/assistant.js) | The AI tab: a chat panel, with ELIZA standing in for an agent |
| [js/openbridge.js](js/openbridge.js) | OpenBridge app shell: top bar, navigation, alert and brilliance menus |
| [css/openbridge.css](css/openbridge.css) | OpenBridge style: our variables mapped onto its tokens |
| [js/palette.js](js/palette.js) | Command palette: scopes, asking, confirming |
| [js/input.js](js/input.js) | Keyboard, mouse, Gamepad API; routing; modality |
| [js/map.js](js/map.js) | MapLibre map, GeoJSON layers, the live overlay |
| [js/fpv.js](js/fpv.js) | three.js camera view and the HUD |
| [js/ui.js](js/ui.js) | Roster, alerts, hop bar, hint bar, controls sheet |
| [js/app.js](js/app.js) | State, modes, transitions, frame loop |

The parts are plain scripts sharing `window.GCS`, loaded in order by
[js/main.js](js/main.js), with MapLibre and three.js as globals
([js/globals.js](js/globals.js)). This is deliberate for a mockup: it's
quick to change, but it isn't the structure the real app should have.
