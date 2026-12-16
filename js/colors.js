// The colour panel ("Dev: colours…"): a picker for every colour on the map
// that carries a meaning (GCS.COLOR_ROLES, util.js). Changes show at once and
// are remembered where the browser allows; the line of values at the bottom
// is for copying a palette out once it's right.

(function () {
  const W = GCS.world;
  const { el, inkOn } = GCS.util;
  let root = null;

  // Push the palette to everything that doesn't read GCS.colors each frame.
  function apply({ save = true } = {}) {
    const c = GCS.colors;
    const b = document.body.style;
    b.setProperty("--landed", c.landed);
    b.setProperty("--ink", inkOn(c.friend));
    b.setProperty("--ink-landed", inkOn(c.landed));
    b.setProperty("--dot-warn", c.warn);
    b.setProperty("--dot-crit", c.crit);
    b.setProperty("--sel", c.selected);
    W.setColorScheme(W.colorScheme);
    // The task shapes are painted into the map's own layers rather than read
    // each frame, so re-apply the theme to repaint them.
    GCS.app?.setTheme?.(GCS.state.theme);
    if (save) {
      try {
        localStorage.setItem("gcs-colours", JSON.stringify(c));
      } catch {}
    }
    if (root) {
      for (const inp of root.querySelectorAll("input[type=color]")) inp.value = c[inp.dataset.role];
      root.querySelector("textarea").value = GCS.COLOR_ROLES.map(([id]) => `${id} ${c[id]}`).join(", ");
    }
  }

  function build() {
    root = el("div");
    root.id = "colours";
    root.style.cssText =
      "position:absolute;right:12px;bottom:44px;z-index:30;width:300px;max-height:calc(100% - 120px);overflow:auto;padding:10px 12px;border-radius:8px;" +
      "background:var(--panel-solid,#12171c);color:var(--text,#e9eef2);border:1px solid var(--k-44505c,#44505c);box-shadow:0 6px 24px rgba(0,0,0,.35);font-size:13px";
    const head = el("div");
    head.style.cssText = "display:flex;align-items:center;gap:8px;margin-bottom:8px";
    const title = el("b", "", "Map colours");
    title.style.flex = "1";
    const close = el("button", "", "×");
    close.type = "button";
    close.title = "Close";
    close.style.cssText = "font-size:18px;line-height:1;padding:2px 8px;cursor:pointer";
    close.onclick = () => toggle(false);
    head.append(title, close);
    root.append(head);

    const presets = el("div");
    presets.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px";
    for (const name of Object.keys(GCS.PALETTES)) {
      const b = el("button", "", name);
      b.type = "button";
      b.style.cssText = "padding:4px 10px;cursor:pointer";
      b.onclick = () => {
        Object.assign(GCS.colors, GCS.PALETTES[name]);
        apply();
      };
      presets.append(b);
    }
    root.append(presets);

    for (const [id, name, hint] of GCS.COLOR_ROLES) {
      const row = el("label");
      row.style.cssText = "display:flex;align-items:center;gap:10px;padding:3px 0;cursor:pointer";
      const inp = el("input");
      inp.type = "color";
      inp.dataset.role = id;
      inp.value = GCS.colors[id];
      inp.style.cssText = "width:40px;height:28px;padding:0;border:0;background:none;flex:none;cursor:pointer";
      inp.oninput = () => {
        GCS.colors[id] = inp.value;
        apply();
      };
      const text = el("span");
      text.append(el("div", "", name));
      if (hint) {
        const h = el("div", "", hint);
        h.style.cssText = "font-size:12px;opacity:.65";
        text.append(h);
      }
      row.append(inp, text);
      root.append(row);
    }

    const note = el("div", "", "Your palette, to copy out:");
    note.style.cssText = "margin-top:8px;font-size:12px;opacity:.75";
    const ta = el("textarea");
    ta.readOnly = true;
    ta.rows = 4;
    ta.style.cssText = "width:100%;box-sizing:border-box;font:12px ui-monospace,Menlo,monospace;margin-top:4px;background:transparent;color:inherit";
    ta.onfocus = () => ta.select();
    const copy = el("button", "", "Copy");
    copy.type = "button";
    copy.style.cssText = "margin-top:4px;padding:4px 10px;cursor:pointer";
    copy.onclick = async () => {
      ta.select();
      try {
        await navigator.clipboard.writeText(ta.value);
        copy.textContent = "Copied";
      } catch {
        copy.textContent = "Select the text and copy it";
      }
      setTimeout(() => (copy.textContent = "Copy"), 2500);
    };
    root.append(note, ta, copy);
    // Typing and clicking in the panel isn't for the map's shortcuts.
    for (const ev of ["keydown", "keyup", "pointerdown", "wheel", "contextmenu"]) root.addEventListener(ev, (e) => e.stopPropagation());
    document.getElementById("stage").append(root);
  }

  function toggle(on = !(root && !root.hidden)) {
    if (!root) build();
    root.hidden = !on;
    apply({ save: false });
  }

  GCS.colorsPanel = { toggle, apply, isOpen: () => !!root && !root.hidden };
  apply({ save: false });
})();
