// Input: keyboard, mouse and gamepad, routed to whatever has focus. The order
// is: controls sheet, palette, point picking, then the command registry.
//
// Discrete presses become commands (GCS.commands.forKey / forButton). Held
// keys and sticks are axes, read every frame by app.js; they never go through
// the registry. Whichever device was used last sets state.modality, which
// decides which glyphs the hint bar and palette show.

(function () {
  const S = () => GCS.state;
  const held = new Set(); // KeyboardEvent.code

  function setModality(m) {
    if (S().modality === m) return;
    S().modality = m;
    GCS.emit("modality");
  }

  // "Ctrl+Shift+K"-style names. Shift is dropped for punctuation, since it's
  // what produces the character ("?" not "Shift+/").
  function keyName(e) {
    let k = e.key;
    if (k === " ") k = "Space";
    const printable = k.length === 1;
    if (printable && /[a-z]/i.test(k)) k = k.toUpperCase();
    const mods = [];
    if (e.ctrlKey || e.metaKey) mods.push("Ctrl");
    if (e.altKey) mods.push("Alt");
    if (e.shiftKey && !(printable && !/[A-Z]/.test(k))) mods.push("Shift");
    return [...mods, k].join("+");
  }

  window.addEventListener("keydown", (e) => {
    setModality("kbm");
    const k = keyName(e);
    if (GCS.ui.helpOpen()) {
      if (["Escape", "?", "F1"].includes(k)) GCS.ui.hideHelp();
      e.preventDefault();
      return;
    }
    if (GCS.palette.isOpen()) {
      if (GCS.palette.onKey(e, k)) e.preventDefault();
      return;
    }
    if (e.target.closest?.("input, textarea")) return;
    if (k === "Escape" && GCS.taskdata.isOpen()) {
      GCS.taskdata.close();
      e.preventDefault();
      return;
    }
    held.add(e.code);
    if (S().pick) {
      if (k === "Escape") GCS.app.cancelPick();
      else if (k === "Enter") GCS.app.confirmPick();
      else if (k === "Backspace") GCS.app.undoPickPoint();
      else if ((k === "c" || k === "C") && S().pick.kind === "polygon") GCS.app.togglePickCircle();
      else if (S().pick.kind === "paint" && ["1", "2", "3"].includes(k)) GCS.app.setBrush(+k - 1);
      else if (S().pick.kind === "paint" && (k === "e" || k === "E")) GCS.app.toggleErase();
      // The key you pressed to start it takes it back, so a key you hit by
      // mistake isn't a prompt you have to find your way out of.
      else if (S().pick.cmdId && GCS.commands.forKey(k)?.id === S().pick.cmdId) GCS.app.cancelPick();
      e.preventDefault();
      return;
    }
    const cmd = GCS.commands.forKey(k);
    if (cmd) {
      e.preventDefault();
      if (!e.repeat) GCS.commands.execute(cmd);
    } else if (["Tab", "Space", " ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "/", "F1"].includes(e.key)) {
      e.preventDefault();
    }
  });
  window.addEventListener("keyup", (e) => held.delete(e.code));
  window.addEventListener("blur", () => held.clear());
  for (const ev of ["pointerdown", "wheel"]) window.addEventListener(ev, () => setModality("kbm"), { passive: true });
  window.addEventListener("pointermove", (e) => (Math.abs(e.movementX) + Math.abs(e.movementY) > 2 ? setModality("kbm") : null));

  const any = (...codes) => codes.some((c) => held.has(c));
  const axis = (neg, pos) => (any(...pos) ? 1 : 0) - (any(...neg) ? 1 : 0);

  // Keyboard axes for the current mode. Shift/Ctrl suspend them, so Shift+R
  // (return to launch) doesn't also climb.
  function keyAxes() {
    if (any("ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "MetaLeft", "MetaRight")) return null;
    if (S().mode === "remote") {
      return {
        fwd: axis(["KeyS"], ["KeyW"]),
        right: axis(["KeyA"], ["KeyD"]),
        yaw: axis(["KeyQ", "ArrowLeft"], ["KeyE", "ArrowRight"]),
        up: axis(["KeyF"], ["KeyR"]),
        gimbal: axis(["ArrowDown"], ["ArrowUp"]),
      };
    }
    return {
      panX: axis(["KeyA", "ArrowLeft"], ["KeyD", "ArrowRight"]),
      panY: axis(["KeyS", "ArrowDown"], ["KeyW", "ArrowUp"]),
      rot: axis(["KeyQ"], ["KeyE"]),
      tilt: axis(["KeyF"], ["KeyR"]),
    };
  }

  // ---- Gamepad --------------------------------------------------------------

  // Standard mapping, button index order.
  const NAMES = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "View", "Menu", "LS", "RS", "Up", "Down", "Left", "Right"];
  const prev = new Array(NAMES.length).fill(false);
  const heldFor = new Array(NAMES.length).fill(0);
  const REPEATS = new Set(["Up", "Down"]);
  let connected = null;

  const dz = (v, d = 0.16) => (Math.abs(v) < d ? 0 : (v - Math.sign(v) * d) / (1 - d));

  function press(b) {
    setModality("pad");
    if (GCS.ui.helpOpen()) {
      if (b === "B" || b === "Menu") GCS.ui.hideHelp();
      return;
    }
    if (GCS.palette.isOpen()) return GCS.palette.onButton(b);
    if (S().pick) {
      const shape = S().pick.kind !== "point";
      if (b === "A") S().pick.kind === "paint" ? GCS.app.paintDab() : shape ? GCS.app.addPickPoint() : GCS.app.confirmPick();
      else if (b === "Y" && shape) GCS.app.confirmPick();
      else if (b === "X" && shape) GCS.app.undoPickPoint();
      else if (b === "B") GCS.app.cancelPick();
      return;
    }
    const cmd = GCS.commands.forButton(b);
    if (cmd) GCS.commands.execute(cmd);
  }

  // Returns the sticks and triggers, or null with no pad.
  function pollPad(dt) {
    const pads = navigator.getGamepads ? [...navigator.getGamepads()] : [];
    const gp = pads.find((p) => p && p.connected);
    if (!gp) {
      if (connected) {
        connected = null;
        GCS.app.toast("Controller disconnected");
      }
      return null;
    }
    if (connected !== gp.id) {
      connected = gp.id;
      GCS.app.toast(`Controller connected`);
    }
    NAMES.forEach((n, i) => {
      const down = !!gp.buttons[i]?.pressed;
      if (down && !prev[i]) {
        heldFor[i] = 0;
        press(n);
      } else if (down && REPEATS.has(n) && GCS.palette.isOpen()) {
        heldFor[i] += dt;
        if (heldFor[i] > 0.35) {
          heldFor[i] -= 0.09;
          press(n);
        }
      }
      prev[i] = down;
    });
    const a = {
      lx: dz(gp.axes[0] ?? 0),
      ly: dz(gp.axes[1] ?? 0),
      rx: dz(gp.axes[2] ?? 0),
      ry: dz(gp.axes[3] ?? 0),
      lt: gp.buttons[6]?.value ?? 0,
      rt: gp.buttons[7]?.value ?? 0,
    };
    if (Math.abs(a.lx) + Math.abs(a.ly) + Math.abs(a.rx) + Math.abs(a.ry) + a.lt + a.rt > 0.05) setModality("pad");
    return a;
  }

  GCS.input = { keyAxes, pollPad, held, keyName };
})();
