# Actions over SpiriSynq

Draft, 2026-12-05. For review; not part of the mockup yet.

An **action** is something one robot does when asked: go to a point, follow a
car, look at something, release the gripper. It runs on the robot, in the app
that offers it. A short action just returns its result. A long one starts a
**run**: an object on the network that reports what the robot is doing and can
be cancelled.

A run that drives part of the robot (its motion, its camera, its payload) has
**control** of that channel. The action's own code takes control with a
heartbeat from its main loop, through SpiriMav, and keeps it only as long as
that loop keeps heartbeating. SpiriMav keeps track of who has control and only
accepts commands from that run. A caller doesn't deal with control: it starts
an action, and the action either gets its channel or fails. A run can also hold
control **preemptibly**, for things that should get out of the way: anyone who
wants the channel takes it, and the run finds out from its next heartbeat. And
any run can be **paused**: SpiriMav stops its channels at once, and its next
heartbeat waits until it's resumed, so actions get pause without writing any.

A **task** (watch, patrol, survey, follow) is different from an action in where
it runs and how many robots it uses, not in how long it lasts:

| | Action | Task |
| --- | --- | --- |
| Runs on | The robot, in the app that offers it | The task server |
| Robots | One | A group that takes turns |
| Lasts | A moment, or until done or cancelled | Until done or removed |
| Made of | The robot's own behaviour | Actions it starts on its robots |

A point watch starts `goto` on the drone on station. When that drone runs low,
the watch starts `goto` on a relief drone, then cancels the first drone's run
and starts `return_home` on it. The GCS starts the same `goto` when an operator
asks for it. Every caller starts actions the same way.

Actions are SpiriSynq remote methods on objects that a robot or its apps own.
A caller finds a robot's actions by listing what's under `<hostname>/actions`,
and reads the schemas their owners serve. Nothing is registered anywhere else:
an app that's running offers its actions, and an app that stops takes them
away.

Examples are YAML: schemas as SpiriSynq serves them (`<topic>/sr_object_schema`),
and objects and calls as they appear on the network. The one exception is the
action's main loop, in [Control of a channel](#control-of-a-channel), which is Python because it's code.

Marked **proposed**: things SpiriSynq or SpiriMav don't have today and this
design would add.

## Where actions live

Actions live on objects whose type derives from one base type, `RobotActions`.
A robot's other remote methods (internal, maintenance, services calling each
other) aren't actions.

Each app that offers actions owns one such object under
`<hostname>/actions/<app>`, where the hostname is the robot's:

```yaml
# Objects on the network for one drone
mu-3/robot:                 # the robot itself (SpiriMav)
mu-3/runs/flight-k7q2x-41:  # one run, owned by the app running it
mu-3/actions/flight:        # goto, follow, orbit, hold, return_home, land, take_off
mu-3/actions/camera:        # look_at, scan, level, ir (SpiriCamera)
mu-3/actions/gripper:       # release (a gripper app, only on drones that have one)
```

The base type (**proposed**, a shared Spiri type):

```yaml
"$schema": "https://json-schema.org/draft/2020-12/schema"
x-spirisynq-schema: 3
"$id": "urn:pypi:spiri-actions:1.0.0:spiri_actions.RobotActions"
title: RobotActions
type: object
description: Actions a caller can start on one robot.
properties:
  unavailable:
    description: >-
      Actions that can't start right now, by method name, with the reason.
      An action not listed is available.
    type: object
    additionalProperties:
      type: string
    default: {}
    x-ignore-incoming: true
x-remote-methods: {}
```

`unavailable` lets a caller see that an action will fail before it calls it.
It's an ordinary field, so it costs no extra call over a poor link. Only the
owner writes it.

To find what a robot can do, list its actions, filtered to the base type:

```yaml
# list_topics(prefix="mu-3/actions", type_filter=RobotActions)
- topic: mu-3/actions/flight
  type: "urn:pypi:spiri-flight:1.0.0:spiri_flight.FlightActions"
- topic: mu-3/actions/camera
  type: "urn:pypi:spiricamera:0.4.0:spiricamera.CameraActions"
- topic: mu-3/actions/gripper
  type: "urn:pypi:spiri-gripper:0.4.0:spiri_gripper.Gripper"
```

Then fetch the schema of each type it hasn't seen before. A caller asks one
robot at a time, when it needs to; nothing reads every action on the network.
An action object can technically live elsewhere in the tree, but then it isn't
found as that robot's action.

## One action

An action is one entry under `x-remote-methods` in a type that derives from
`RobotActions`. This is the flight app's type with three actions: `goto` and
`follow`, which start runs, and `set_home`, which just returns. In Python:

```yaml
# FlightActions, as declared
goto(self, target: Pose | Position, altitude_m: float = 40) -> Run
follow(self, target: Position, distance_m: float = 30, altitude_m: float = 35) -> Run
set_home(self) -> str
```

What SpiriSynq generates from that (checked against SpiriSynq 1.0.0rc1). The
`Position` `$id` is the real one; the others are placeholders, which will come
from each type's package. `Pose`'s own definitions are cut short here:

```yaml
"$schema": "https://json-schema.org/draft/2020-12/schema"
x-spirisynq-schema: 3
"$id": "urn:pypi:spiri-flight:1.0.0:spiri_flight.FlightActions"
title: FlightActions
type: object
description: Flight actions for one drone.
x-bases:
  - "urn:pypi:spiri-actions:1.0.0:spiri_actions.RobotActions"
properties:
  unavailable:
    type: object
    additionalProperties:
      type: string
    default: {}
    x-ignore-incoming: true
x-remote-methods:
  goto:
    description: Fly to a point, or to where something is, and hold there.
    parameters:
      type: object
      properties:
        target:
          anyOf:
            - "$ref": "#/$defs/Pose"
            - type: string
              x-yaml-tag: "!Link"
              x-link: "urn:pypi:SpiriSynq:1.0.0rc1:SpiriSynq.example_types.position.Position"
        altitude_m:
          type: number
          default: 40
      required:
        - target
      additionalProperties: false
    returns:
      type: string
      x-yaml-tag: "!Link"
      x-link: "urn:pypi:spiri-actions:1.0.0:spiri_actions.Run"
  follow:
    description: Keep up with something that moves, until cancelled.
    parameters:
      type: object
      properties:
        target:
          type: string
          x-yaml-tag: "!Link"
          x-link: "urn:pypi:SpiriSynq:1.0.0rc1:SpiriSynq.example_types.position.Position"
        distance_m:
          type: number
          default: 30
        altitude_m:
          type: number
          default: 35
      required:
        - target
      additionalProperties: false
    returns:
      type: string
      x-yaml-tag: "!Link"
      x-link: "urn:pypi:spiri-actions:1.0.0:spiri_actions.Run"
  set_home:
    description: Make the drone's current position its home.
    parameters:
      type: object
      properties: {}
      required: []
      additionalProperties: false
    returns:
      type: string
"$defs":
  Pose:
    title: Pose
    type: object
    x-yaml-tag: "!Pose"
    properties:
      offset:      {"$ref": "#/$defs/Offset"}
      orientation: {anyOf: [{"$ref": "#/$defs/Orientation"}, {type: "null"}]}
      accuracy:    {anyOf: [{"$ref": "#/$defs/Accuracy"}, {type: "null"}], default: null}
  # Offset, Orientation, Accuracy: SpiriSynq's, as generated
```

| Part | Meaning |
| --- | --- |
| method name (`goto`) | The action's name; with the type, its identity (below). snake_case, a verb. |
| `description` | What it does, in one sentence: the method's docstring. |
| `parameters` | Its arguments, from the type hints. |
| `returns` | A link to a `Run` (from `-> Run`): a long action. Anything else: a short action, and this is its result. |

All of it comes from the declaration; nothing in the schema is written by hand.
Which channel an action controls isn't in the schema: the action's code takes
control when it runs (see [Control of a channel](#control-of-a-channel)).

### Identity

An action is identified by its **type and method name**, not by the object it's
on:

```yaml
action:
  type: "urn:pypi:spiri-flight:spiri_flight.FlightActions"   # $id without the version
  method: goto
```

Code that works with an action on any robot (a task, a tool, the GCS) refers to
it this way. Whether a robot has it is answered by listing that robot's
`<hostname>/actions`.

The version is left out on purpose, so a reference survives an app upgrade. If
an upgrade changes an action's parameters, callers see the new ones in the
schema the owner serves.

## Targets: points and things that move

An action's arguments are whatever its method declares; nothing requires any
particular argument (`set_home` and `release` take none). This section is a
convention for the actions that need a place.

Actions that go somewhere or look at something take a `target`. A target is
either a fixed `Pose` or a link to a `Position`: anything in SpiriSynq's pose
tree. A detection, a TAK contact, another robot, a robot's camera, or a point
placed relative to any of those.

`Pose`, `Offset`, `Accuracy` and `Position` are SpiriSynq's own types
(`SpiriSynq.example_types.position`). Poses are in the root frame, ECEF, in
metres. The fixed point below is on Citadel Hill, 44.6469° N 63.5801° W, 60 m
above the ellipsoid.

```yaml
# a fixed point: a Pose with no orientation
target: !Pose
  offset: !Offset {x: 2022411.7, y: -4070571.4, z: 4459558.8}
  orientation: null

# anything in the pose tree
target: !Link cam-mast/detections/D-212     # a detection
target: !Link spiritak/contacts/ALPHA-2     # a TAK contact
target: !Link mu-1/robot                    # another robot
```

(The detection and contact topics are examples; where those objects live is
up to the services that own them.)

A link typed `Position` accepts any subclass of it: SpiriSynq checks that the
linked object's type is `Position` or lists it in its `x-bases`. An action
never needs to know what kind of thing it was given.

What the action reads is the target's `pose`: its place in the root frame,
worked out by the target's owner, with its `accuracy` when the owner knows it.

### Targets relative to something else

A `Position` can be placed relative to another one (`relative_to`, and its
pose there, `mount`). So "20 m behind the convoy's lead vehicle" is a
`Position` of its own, and following it needs nothing from the action:

```yaml
# convoy/lead/escort-point: a Position the caller owns
relative_to: !Link convoy/lead
mount: !Pose
  offset: !Offset {x: -20, y: 0, z: -30}    # 20 m behind, 30 m up (FRD)
```

```yaml
key: mu-3/actions/flight/@follow
arguments:
  target: !Link convoy/lead/escort-point
```

### How a robot follows a target

The app running the action mirrors the **one object** it was given, and nothing
else. There may be hundreds of detections on the network; a robot following one
of them receives only that one's `pose`. SpiriSynq publishes a `Position`'s
`pose` only while someone is following it, so this costs one small value per
update.

| Action | Given a `Pose` | Given a `Position` |
| --- | --- | --- |
| `goto` | Flies there, holds | Flies towards the target's latest pose; holds where the target was on arrival |
| `follow` | Not allowed: a pose doesn't move | Keeps `distance_m` from the target until cancelled |
| `look_at` | Points the camera there | Keeps the camera on the target until cancelled |

What an action does about a target is deliberately simple:

- **It goes towards the last pose it has.** If the target stops updating, the
  action carries on towards where it was last, until it's cancelled. Whether a
  target is stale, and what to do then, is up to the caller: a task can
  cancel, retarget, or do something of its own.
- **If the target disappears, the run fails.** The target's owner closes it, or
  its liveliness goes. The run ends as `failed`, with `ended_by: target
  gone`, and the robot does the channel's safe stop.
- **If the target has no pose when the action starts** (`pose` is `None`), the
  action fails at once with an error.

## Control of a channel

A robot can do several things at once (fly to a point while its camera looks at
something else), but only one run can have **control** of each **channel**.
Channels are per robot; the usual ones:

| Channel | Actions that take control of it |
| --- | --- |
| `motion` | goto, follow, orbit, hold, return_home, land, take_off, manual flight |
| `camera` | look_at, scan, manual camera control |
| `payload` | gripper, loudspeaker, spotlight |

Short actions don't take control of anything.

### Control is a heartbeat

A run takes control from its own main loop, every pass, before it sends
anything on that channel. SpiriMav provides the call (**proposed**); the action
doesn't implement anything itself:

```python
# Inside FlightActions.goto's run
while not self.run.cancelled:
    await self.robot.motion_control_heartbeat()
    self.robot.send_mavlink(setpoint)
    ...
```

The heartbeat takes a `lock_token` keyword argument, which says who is
heartbeating. It's generated automatically by default: the tooling fills in the
current run's topic, so an action normally doesn't pass it.

```python
await self.robot.motion_control_heartbeat()                            # lock_token = the current run's topic
await self.robot.motion_control_heartbeat(lock_token="mu-3/runs/...")  # set explicitly
```

With that token:

- No one has control: the heartbeat takes it for `lock_token`.
- `lock_token` has control: the heartbeat keeps it. Calling again with the same
  token never raises.
- Another token has control: the heartbeat raises, unless that control is
  preemptible (see [Preemptible control](#preemptible-control)).

The heartbeat returns `True` when the caller has control after it. It's
awaited because it can wait: while the robot is paused, it doesn't return
(see [Pausing](#pausing)).

There's no separate acquire or release: the first heartbeat takes control, each
one after keeps it, and when they stop, control times out.

SpiriMav goes by the token, not by working out who the caller is from the
connection. That's more reliable: a token means the same thing however the
heartbeat arrived.

The default token is the run's topic. Each run has its own, so SpiriMav tells every
run apart, even two in the same app, and the token is readable: it's what
SpiriMav names in errors and when a run goes quiet, and you can look it up on
the network.

```yaml
lock_token: mu-3/runs/flight-k7q2x-41
```

A run's topic is unique by construction (see [Runs](#runs)), including across
restarts. That matters because an app's counter starts again when it restarts:
without the random part, a stuck process that woke up after a restart could
heartbeat a token that now belongs to a new run, and SpiriMav would accept it.

The heartbeat must be called from the run's main loop, once per pass, not from
a timer or a background thread. That's the point of the timeout: it shows that
the action's logic is still running, not just its process. An action that's
stuck (a deadlock, an unhandled error, a loop waiting on something that never
comes) stops heartbeating and loses control. SpiriSynq liveliness can't tell
that: a process with a stuck main loop is still alive.

SpiriMav only accepts commands on a channel from the holder of its control, so
a process that has lost control can't keep driving the robot.

Each channel has its own heartbeat: `motion_control_heartbeat()`,
`camera_control_heartbeat()`, `payload_control_heartbeat()`. And each has a
check, `motion_control_holder()` and so on, which says who has control without
taking it (see below).

### Control lives in SpiriMav, not on the network

Who has control of a channel is state inside SpiriMav, on the robot. It isn't a
SpiriSynq object, and nothing publishes it. Zenoh is unreliable by design
(messages drop, arrive late, or arrive twice), so a control table mirrored over
it would be stale or wrong exactly when it matters. The heartbeat is the only
traffic, and it stays on the robot: from the app running the action to
SpiriMav.

### A channel someone else controls is an error

A run that can't take control fails at once. Nothing is replaced, broken or
queued, except a run whose control is preemptible: that one is taken over (see
[Preemptible control](#preemptible-control)).

To find out who has control, ask SpiriMav with the channel's check
(**proposed**, a remote method on `<hostname>/robot`, like the heartbeat):

```yaml
# motion_control_holder(self) -> ControlHolder | None
# Who has control of motion right now: their lock_token and whether it's
# preemptible, or null if no one. Doesn't take or keep control.

# call
key: mu-3/robot/@motion_control_holder
arguments: {}

# reply
result: {lock_token: mu-3/runs/flight-k7q2x-41, preemptible: false}
```

An action uses it when its heartbeat raises, to get the holder as data rather
than out of the exception's message:

```python
try:
    await self.robot.motion_control_heartbeat()
except ControlHeld:
    holder = self.robot.motion_control_holder()   # ControlHolder, or None
    raise ControlHeld(f"motion is controlled by {holder.lock_token}", holder=holder)
```

The answer is a snapshot: control can change hands right after. `None` means
the holder stopped between the two calls, and the action can just heartbeat
again. Because the holder's token is its run's topic, it's also where to look
up that run, or cancel it.

The caller sees the failure as the error when it starts the action:

```yaml
# call
key: mu-3/actions/flight/@goto
arguments:
  target: !Pose {offset: !Offset {x: 2022448.1, y: -4070448.7, z: 4459653.7}, orientation: null}

# reply
error: "motion is controlled by mu-3/runs/flight-k7q2x-41 (goto, started by tasks/TK-3)"
```

Control stays where it is until its holder stops heartbeating. To fly mu-3
while TK-3's run has `motion`, cancel that run, then start your own. Nothing on
a robot ever ends as a side effect of someone else starting something, unless
it said it should, by holding control preemptibly.

Between one run ending and the next starting, the channel is free, and another
caller can take it. That's acceptable.

### Preemptible control

Some runs should just get out of the way: a PTZ camera scanning its sector, a
drone holding position after its task let it go, a camera pointed at a task's
area by default. They're worth doing until someone wants the channel for
something else, and then they shouldn't be in the way or make anyone cancel
them first.

Such a run heartbeats with `preemptible=True` (**proposed**):

```python
# Inside CameraActions.scan's run
while not self.run.cancelled:
    if not await self.robot.camera_control_heartbeat(preemptible=True):
        holder = self.robot.camera_control_holder()
        return self.run.end("cancelled", ended_by=f"preempted by {holder}")
    self.robot.send_gimbal(next_step())
```

It's control like any other, held by a heartbeat with a token and timed out
the same way, with these differences:

| Heartbeat | No one has control | It has control | A preemptible run has control | A run has control |
| --- | --- | --- | --- | --- |
| `preemptible=False` (the default) | Takes it | Keeps it | **Takes it** | Raises |
| `preemptible=True` | Takes it, preemptibly | Keeps it | Returns `False` | Returns `False` |

- **A preemptible heartbeat never raises** because of who has control: it
  returns `False` when the caller doesn't have it. That's the "lock that
  returns false": no exception to catch, just a value to check each pass.
- **An ordinary heartbeat takes control from a preemptible holder** instead
  of raising. The holder isn't told then; its next heartbeat returns `False`.
  Meanwhile SpiriMav already refuses its commands, so nothing it sends after
  the handover reaches the robot.
- **A preemptible heartbeat never takes control from anyone**, not even from
  another preemptible run. Otherwise two of them would take it back and forth
  every pass.
- **No safe stop at the handover.** Control goes straight to the new holder,
  which commands the channel on its next pass. A safe stop between them would
  only jerk the robot.
- **A run can hold one channel preemptibly and another firmly.** It's per
  heartbeat, per channel: a watch's drone can hold `motion` firmly and
  `camera` preemptibly, so an operator can look around through its camera
  without taking it off station.
- **A heartbeat can change it.** The next heartbeat from the same token with
  the other value changes how control is held, both ways.

What the run does on `False` is up to it. Most end, as above: the run ends
`cancelled`, with `ended_by: preempted by <token>`, so anyone reading it sees
who took over. A run that should carry on afterwards can keep heartbeating
instead: while someone else has control it gets `False` and sends nothing,
and once the channel is free its heartbeat takes control back. That's how a
PTZ's scan resumes after an operator lets go of the camera.

`camera_control_holder()` and the others say whether control is held
preemptibly, since that decides whether starting something on the channel
will work:

```yaml
# reply
result: {lock_token: mu-3/runs/camera-k7q2x-12, preemptible: true}
```

The caller doesn't choose: the action's code does, in its heartbeat. Its
description in the schema says which channels it holds preemptibly, so a
caller can read it before starting it.

### When a run goes quiet

The timeout is how an unresponsive action is caught. If a run's main loop
stops heartbeating, its control times out after a limit set in SpiriMav.
SpiriMav then frees the channel and does that channel's safe stop: a drone
holds where it is, a camera stops moving. SpiriMav knows which run went quiet,
so the failure is attributed to that action, not just "something stopped". The
run ends as `failed`, with `ended_by: unresponsive (control timed out)`, if its
owner is still there to write it.

## Pausing

Pause stops what robots are doing without ending it, and resume carries on.
It works on one run, one robot, or everything an operator can reach, and it
has to work the same for every action, within a known time, whoever wrote the
action.

### The heartbeat waits

Actions don't implement pause. A paused run's heartbeat doesn't return until
it's resumed:

```python
while not self.run.cancelled:
    await self.robot.motion_control_heartbeat()   # waits here while paused
    self.robot.send_mavlink(next_setpoint())
    await sleep(0.2)
```

An action written for the heartbeat is pausable without doing anything else:
its loop stops at the heartbeat and carries on from there. There's no pause
flag to check and nothing to get wrong. This is why the heartbeat waits instead
of returning `False`: a `False` would have to be handled in every action, and
an action that forgot would treat a pause as losing control and end.

### Pause doesn't wait for the action

Waiting at the heartbeat is how the action's code finds out. The pause itself
happens in SpiriMav, at once, when the pause call arrives:

1. SpiriMav does each paused channel's safe stop: a drone holds where it is, a
   camera stops moving, a payload stays as it is.
2. It refuses commands from the paused run, as it does from a run without
   control.
3. The run's next heartbeat waits.

So the time a pause takes is the time for the call to reach the robot, not
the time the action takes to notice. Whatever the action sends between the
pause and its next heartbeat is refused. A slow loop, a loop that's stuck, or
an action written carelessly can't delay a pause.

A paused run keeps control, and its control doesn't time out while it's
paused: SpiriMav knows it's waiting, and nothing is being commanded. The
timeout starts again when the heartbeat returns.

A paused run's control can be taken, as if it were preemptible: an ordinary
heartbeat from another run takes it. That's what lets manual control step in
(see [Manual control](#manual-control)).

### Resume

On resume, SpiriMav lets commands from the run through again and its waiting
heartbeat returns `True`. If another run took control while it was paused, its
heartbeat takes control back if the channel is free by then, and returns
`False` if it isn't, as for a preemptible run. The loop carries on from where it stopped, in a world
that may have changed while it waited: the target moved, the drone drifted,
the battery dropped. An action that works out what to do from the current state
on each pass (as `goto` and `follow` do) handles that without anything special.
An action that needs to know can read how long it was paused from its run
(`self.run.paused_for`).

Cancelling a paused run works as usual: its heartbeat raises `Cancelled`, and
the run ends `cancelled`.

### Who pauses what

| Pause | Call (**proposed**) | What stops |
| --- | --- | --- |
| One run | `<run>/@pause`, `<run>/@resume` | That run's channels |
| One robot | `<hostname>/robot/@pause`, `@resume` | Every run on the robot, every channel |
| Everything | The GCS pauses each robot it can reach, and the task server pauses its tasks | Every robot that got the call |

There's no central switch to pause everything: there's no central server. The
GCS calls each robot, and shows which ones confirmed. A robot out of contact
doesn't get the call, and the GCS has to say so: "paused 6 of 7; mu-4 not
reached".

Tasks have to be paused too, on the task server. Otherwise a watch would see
its drone stop and send a relief, or treat the pause as a failure.

Pauses are named by who made them. A robot stays paused while any pause on it
is held, and `resume` removes only the caller's own. If an operator pauses
everything and the task server pauses mu-3 for its own reasons, the operator's
resume doesn't restart mu-3.

Pauses are kept by SpiriMav, which is what holds a paused run's heartbeat. A
**run** can make a pause too, named by its `lock_token`. That pause lasts as
long as the run has control of the channel: when the run ends, is cancelled,
or goes quiet and times out, SpiriMav lifts it and the paused run resumes
without anyone calling `resume`. That's how manual control gives a drone back
(see [Manual control](#manual-control)).

While a robot is paused, starting a long action on it fails ("mu-3 is
paused"), rather than starting a run that would wait unseen. Short actions
still work, and so does manual control (see [It can't be
paused](#it-cant-be-paused)).

A paused run's state is `paused`; the run's owner writes it when its heartbeat
starts waiting. SpiriMav also publishes `paused` on `<hostname>/robot`, so the
GCS can show it. As with control, that's a display, not the enforcement: what
stops the robot is SpiriMav.

## Manual control

An operator flying a drone by hand is the most important thing on the
channel. It's built from what's above (pause, cancel and control), with three
differences that make it the last word: it can't be cancelled from outside,
it can't be paused, and taking over asks the operator what should happen to
whatever the drone was doing.

### Taking over

When an operator takes the flight controls of a drone that's busy, the GCS
asks what to do with what it's doing:

> mu-3 is flying TK-3's goto. **Pause it** (it carries on when you let go) or
> **cancel it**?

`FlightActions.manual` (**proposed**) is a long action like `goto`, started
with that answer. On the robot, as it starts:

1. It asks SpiriMav who has `motion`.
2. If a run has it firmly, manual pauses it or cancels it, as the operator
   chose. A pause is a run's pause, named by manual's own `lock_token`, so it
   lasts as long as manual has control. A cancel is awaited, so manual knows
   the channel is free. A preemptible holder needs neither.
3. Its first heartbeat takes control.

```python
# FlightActions.manual(input, current: "pause" | "cancel"), as it starts
holder = self.robot.motion_control_holder()
if holder and not holder.preemptible:
    if current == "pause":
        await self.robot.pause_run(holder.lock_token)   # held by this run's control
    else:
        await runs.get(holder.lock_token).cancel()      # returns once it has ended
await self.robot.motion_control_heartbeat()             # takes it
```

All of this is on the robot, with no round trip to the GCS or the task
server, so taking over takes as long as one call to the robot (plus the
cancelled run's last pass, if the operator chose cancel).

The task that started the run sees it `paused` (with who paused it) or
`cancelled`, and doesn't treat the robot as failed. With a cancel, the task
decides what to do next, as for any cancelled run.

Between the pause and the heartbeat, another run could take the paused
control first. Manual then fails to start like any action whose channel is
held, saying who has it; trying again deals with that one.

### Flying

The run's loop is on the robot: control is shown by the robot's own loop
heartbeating, not by the GCS. The operator's input reaches it as a SpiriSynq
object the GCS owns, at a fixed rate:

```python
# FlightActions.manual's run
while not self.run.cancelled:
    await self.robot.motion_control_heartbeat()
    sticks = self.input.latest()          # mirror of ops/OP-1/sticks
    if sticks.age > 0.4:                  # input stale: stop, keep control
        v = ZERO
    else:
        v = limit(sticks.velocity, link=self.link_quality, fence=self.geofence)
    self.robot.send_velocity_setpoint(v)
    await sleep(0.05)
```

- **Input** (`ops/OP-1/sticks`, **proposed**): velocity, yaw rate, a
  sequence number and a time, sent about 20 times a second even when the
  sticks don't move. The changing sequence number makes the input its own
  heartbeat. Latest value only, nothing resent: old stick input is worse than
  none. About 50 bytes a time, so SpiriGateway should send it ahead of video.
- **Only its own input**: the run follows the input it was started with
  (`input: !Link ops/OP-1/sticks`), so no one else can steer it, and
  `started_by` says who's flying.
- **Velocity, not raw sticks**: the drone keeps flying itself and holds when
  the sticks are centred. A dropout stops it instead of leaving the last stick
  position applied. The robot limits speed by link quality and keeps to the
  geofence.
- **Input lost**: after about 0.4 s without input the drone hovers and the
  run keeps control ("input lost, holding" in the GCS). After about 10 s the
  run ends and the drone holds; the operator takes control again to carry on.

Take-off and landing stay their own actions: manual refuses to start on the
ground.

### Giving back

Manual doesn't resume anything itself. When its control ends, SpiriMav lifts
the pause it made (if the operator chose pause) and the paused run resumes:
its waiting heartbeat takes control back, and it carries on from where the
drone is now. A `goto` flies back to its point, a `follow` picks its target
up again.

| Manual ended because | Then |
| --- | --- |
| The operator let go | The paused run resumes. |
| The operator's input was lost for about 10 s | The paused run resumes. |
| Manual's own loop went quiet | Control times out and SpiriMav does the safe stop, then the paused run resumes. |

The operator decided at takeover: pause means "carry on when I'm done", for
any of these. If they cancelled instead, the drone holds when manual ends. If
the robot has another pause on it (an operator's "stop everything"), the
paused run stays paused until that one is lifted too.

### It can't be cancelled from outside

Calling `cancel()` on a manual run doesn't cancel it. It's a **request**,
shown to the operator flying:

> The task server asks to cancel your control of mu-3: "TK-3 needs mu-3 for
> relief". **Let go** / **Keep flying**

The `cancel()` call waits for the answer, like any cancel (see
[Cancelling](#cancelling)). If the operator lets go, the run ends and the call
returns `cancelled`. If they keep flying, the call raises `CancelRefused`
with who refused. Only the operator ends their own control, by letting go.

### It can't be paused

Pauses don't apply to a manual run. An operator's "stop everything" stops
every other run on the robot, but not the operator flying it; the GCS that
paused reports "paused 6 of 7; mu-3 is being flown by OP-1", and OP-1 is
told that a stop was called. Starting manual on a paused robot works too:
it's how an operator flies a drone out of a stop.

SpiriMav has to know not to pause it, so it's not something any action can
claim: running as manual control is granted to the flight app alone (by
SpiriConfig, **proposed**), and SpiriMav accepts unpausable, uncancellable
control only from runs of `manual`.

### Another operator

A second operator who tries to take the same drone can't pause or cancel the
first: manual control is held firmly and can't be paused. Their GCS says
"mu-3 is being flown by OP-1" and offers to send a cancel request, which
OP-1 answers as above.

### What still wins over it

ArduPilot's failsafes and an RC transmitter act below SpiriMav (a low-battery
return, a geofence breach, a pilot on the sticks), and win over all of this.

## Starting an action

The caller calls the method on the robot's object. The call goes to the
object's owner and the owner runs it.

A short action returns its result:

```yaml
# call
key: mu-3/actions/flight/@set_home
arguments: {}

# reply
result: Home set to 44.6476, -63.5806
```

A long action starts a run, which takes control of its channel, and returns a
link to the run once it has control:

```yaml
# call
key: mu-3/actions/flight/@goto
arguments:
  target: !Link cam-mast/detections/D-212
  altitude_m: 40

# reply
result: !Link mu-3/runs/flight-k7q2x-41
```

If the action can't start (its channel is held, or anything else), the owner
raises an error:

```yaml
# reply
error: mu-3 is on the ground; take off first
```

The call is over once the reply comes back. The run carries on whether or not
the caller stays connected; it's the run's own loop that keeps control, not
the caller.

## Runs

A run is one action in progress on one robot. It's a SpiriSynq object owned by
the app running it, at `<hostname>/runs/<app>-<process id>-<n>`. Its status is
ordinary fields, so any process can follow what a robot is doing, over a poor
link like any other object.

```yaml
# <hostname>/runs/<app>-<process id>-<n>
mu-3/runs/flight-k7q2x-41
```

| Part | Example | Where it comes from |
| --- | --- | --- |
| hostname | `mu-3` | The robot. |
| app | `flight` | The app that owns the run, so two apps never make the same topic. |
| process id | `k7q2x` | Five random base32 characters, picked once when the process starts. |
| n | `41` | A counter within that process. |

The random part only has to tell restarts of one app on one robot apart, so it
can be short: five base32 characters is about 33 million values. The topic is
also the run's default `lock_token` (see [Control is a heartbeat](#control-is-a-heartbeat)).

The run type (**proposed**, in the shared `spiri-actions` package):

```yaml
# Run, as declared
Run:
  action: ActionId        # type and method
  arguments: dict         # what it was called with
  started_by: str         # who called it: a task, an operator's session
  started_at: float
  state: str              # running | paused | done | failed | cancelled
  progress: str
  progress_pct: float | None
  result: str | None
  ended_by: str | None
  ended_at: float | None
  # every field: written only by the owner (x-ignore-incoming)

  async cancel(self) -> str   # stop this run; returns its final state once it
                          # has ended and its channel is free. Anyone who can
                          # call <run>/@cancel may: Zenoh's access control decides
  pause(self) -> None     # its channels stop at once; its heartbeat waits
  resume(self) -> None    # removes the caller's pause
```

A run, as mirrored, partway through a point watch:

```yaml
# mu-3/runs/flight-k7q2x-41
action:
  type: "urn:pypi:spiri-flight:spiri_flight.FlightActions"
  method: goto
arguments:
  target: !Pose {offset: !Offset {x: 2022411.7, y: -4070571.4, z: 4459558.8}, orientation: null}
  altitude_m: 40
started_by: tasks/TK-3
started_at: 1796479331.0
state: running
progress: 180 m to go
progress_pct: 62
result: null
ended_by: null
ended_at: null
```

### States

| State | Means |
| --- | --- |
| `running` | Doing it. |
| `paused` | Waiting at its heartbeat until resumed. It keeps control. |
| `done` | Finished; `result` says how. |
| `failed` | Couldn't finish, or went quiet and lost control; `result` and `ended_by` say why. |
| `cancelled` | Stopped by `cancel()`, or got out of the way for someone who wanted its channel; `ended_by` says who (`preempted by <token>`). |

There's no state for lost contact: the owner can't write it. A mirror knows
from the run's liveliness when its owner has gone, and treats the last state it
saw as stale. A run that ended stays on the network for a while so its result
can be read, then its owner closes it.

### Cancelling

`cancel()` is awaited, and returns once the run has ended and its channel is
free, with the run's final state:

```python
state = await runs.get("mu-3/runs/flight-k7q2x-41").cancel()   # "cancelled"
```

So a caller that cancels one thing to start another can do them in order,
without polling the run or racing its last pass. The run ends at its next
heartbeat, where it gets `Cancelled`. A run whose loop is stuck never gets
there; its control times out instead, and the call returns `failed`. Either
way the call returns within the control timeout, and a caller that won't wait
that long can stop waiting: the cancel still goes ahead.

The exception is a manual run, where `cancel()` is a request to the operator
and waits for their answer (see [Manual control](#it-cant-be-cancelled-from-outside)).

Over the network it's a remote method call that replies when the run has
ended, so the caller's query timeout has to allow for that: the control
timeout, or for a manual run, as long as the caller is willing to wait for
an operator.

### Listing runs

A robot's runs are found by listing what's under `<hostname>/runs`, so there's
no separate list to keep in step: `list_topics(prefix="mu-3/runs",
type_filter=Run)`. That's the robot's process table: what it's doing and for
whom. Which run has control of which channel is known only to SpiriMav; the runs are
a record of what was started, not of control.

## Open questions

- `Position` lives in SpiriSynq's `example_types`. Once actions depend on it,
  it isn't an example: should it move to a module of its own, so its `$id`
  stays put?
- Fixed targets are ECEF offsets, which nobody can read or check by eye. Is a
  lat/lon shorthand worth having for hand-written YAML, converted with
  `Offset.from_geodetic`?
- What control timeout suits each channel? It's in SpiriMav, so it's one setting
  per robot, not per call.
- Can a run be changed while it runs (a follow told to follow something else),
  through a method on the run, or is that always cancel and start again?
- SpiriMav keeps track of control for now. Where do they live for a fixed camera,
  which has no SpiriMav?
- Do `RobotActions` and `Run` belong in SpiriSynq, SpiriMav, or a
  small shared `spiri-actions` package?
- How long does an ended run stay on the network?
- Preemptible is a yes/no. Is that enough, or do some runs need levels (an
  operator's manual control above a task's, above a default scan)? Levels
  would make "who wins" a rule to learn; yes/no keeps it to one question.
- Should the GCS show that a channel is held preemptibly, so an operator
  knows taking the camera won't need a cancel first?
- Is preemptible declared per action (as proposed), or should a caller be able
  to ask for it when starting one?
- Manual control's timeouts (0.4 s to hover, 10 s to end): what suits the
  mesh radios we plan to test?
- Is there anyone who may end an operator's manual control without asking: a
  safety officer, the operator in charge? Or is the RC transmitter that
  person?
- Does a cancel request to an operator time out, and if so, as refused or as
  accepted?
- The GCS has to show latency while someone flies by hand: video plus input
  delay over several hops can be half a second or more.
- Should any action refuse a pause? Landing, or a return home on low battery,
  might be safer finished. ArduPilot's own failsafes act below actions, so
  pause can't stop those either way.
- What's a drone's safe stop if it can't hold, such as a fixed-wing? Loiter,
  which still moves.
