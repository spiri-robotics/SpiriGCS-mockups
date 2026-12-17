// The OpenBridge app shell, shown with "Dev: style → OpenBridge".
//
// OpenBridge's own web components (from @oicl/openbridge-webcomponents 1.0.1,
// Apache-2.0) laid out as an OpenBridge app: its top bar (menu, app title,
// page name, alerts, dimming, clock, user), its navigation menu as a flyout,
// its alert button and alert menu instead of the alert panel, and its
// brilliance menu for the four palettes and brightness. Everything still runs
// through the command registry; these are other ways in, like the hint bar.

import "@oicl/openbridge-webcomponents/dist/components/top-bar/top-bar.js";
import "@oicl/openbridge-webcomponents/dist/components/navigation-menu/navigation-menu.js";
import "@oicl/openbridge-webcomponents/dist/components/navigation-item/navigation-item.js";
import "@oicl/openbridge-webcomponents/dist/components/brilliance-menu/brilliance-menu.js";
import "@oicl/openbridge-webcomponents/dist/components/alert-button/alert-button.js";
import "@oicl/openbridge-webcomponents/dist/components/alert-menu/alert-menu.js";
import "@oicl/openbridge-webcomponents/dist/components/alert-menu-item/alert-menu-item.js";
import "@oicl/openbridge-webcomponents/dist/components/alert-icon/alert-icon.js";
import "@oicl/openbridge-webcomponents/dist/components/button/button.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-aircraft-drone-medium.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-route.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-location.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-chart-layers.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-alert-list.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-help.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-joystick.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-search.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-palette-day.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-visibility-on-google.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-chart-grid-iec.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-track-on.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-code-google.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-target-camera-outlined.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-close-google.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-history-google.js";
import "@oicl/openbridge-webcomponents/dist/icons/icon-com-message-google.js";

(function () {
  const W = GCS.world;
  const S = () => GCS.state;
  const run = (id) => GCS.commands.run(id);
  let alertKey = ""; // what the alert menu last showed
  let modalityKey = ""; // which input the top bar last showed
  const h = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, "");
      else if (v !== false && v != null) e.setAttribute(k, v);
    }
    e.append(...kids);
    return e;
  };

  // ---- Top bar -----------------------------------------------------------------

  const cmdBtn = h(
    "obc-button",
    { slot: "command-button", variant: "normal", showLeadingIcon: true, onclick: () => run("palette.open") },
    h("obi-search", { slot: "leading-icon" }),
    "Commands",
  );
  const cmdKey = h("span", { class: "ob-key" });
  cmdBtn.append(cmdKey);
  const ops = h("div", { slot: "command-button", class: "ob-ops" });
  // Which input the hints follow (the last device used); click to preview
  // the other, as the mockup's own top bar does.
  const modality = h("obc-button", { slot: "command-button", variant: "flat", class: "ob-modality", onclick: () => run("input.preview") });
  const alertBtn = h("obc-alert-button", { slot: "alerts", counter: true, type: "normal" });
  alertBtn.addEventListener("click-alert", () => toggle("alerts"));
  const clock = h("div", { slot: "clock", class: "ob-clock" });

  const bar = h(
    "obc-top-bar",
    { id: "ob-topbar", appTitle: "SpiriGCS", pageName: "", showDimmingButton: true, showClock: true, showUserButton: true, showAppIcon: true },
    h("obi-aircraft-drone-medium", { slot: "app-icon" }),
    cmdBtn,
    ops,
    modality,
    alertBtn,
    clock,
  );
  bar.addEventListener("menu-button-clicked", () => toggle("nav"));
  bar.addEventListener("dimming-button-clicked", () => toggle("dim"));
  bar.addEventListener("user-button-clicked", () => GCS.ui.toast(`Signed in as ${S().me}. (Operators and handover aren't mocked.)`));
  document.getElementById("topbar").append(bar);

  // ---- Flyouts: navigation, alerts, brilliance -----------------------------------

  const navItem = (label, icon, onclick, slot = "main") => {
    const it = h("obc-navigation-item", { slot, label, hasIcon: true }, h(icon, { slot: "icon" }));
    it.addEventListener("click", () => {
      onclick();
      close();
    });
    return it;
  };
  const tab = (t) => () => {
    if (S().mode === "remote") GCS.app.exitRemote();
    GCS.app.rosterTab(t);
  };
  // The rail: always there (except when remoting), one icon per panel.
  // Clicking the open panel's icon hides the panel and gives the map the room.
  const railTab = (t) => () => {
    const s = S();
    if (s.showRoster && s.rosterTab === t) run("view.roster");
    else tab(t)();
    GCS.ui.update();
  };
  const railItem = (label, icon, onclick, slot = "main", tabId = null) => {
    const it = h("obc-navigation-item", { slot, label, hasIcon: true, title: label }, h(icon, { slot: "icon" }));
    it.addEventListener("click", onclick);
    // Dragging a robot card over an icon opens that panel (to drop it on a
    // task), as the tabs did.
    if (tabId) it.addEventListener("dragenter", () => S().rosterTab !== tabId && GCS.app.rosterTab(tabId));
    return it;
  };
  const rail = h(
    "obc-navigation-menu",
    { id: "ob-rail", variant: "icon-only" },
    railItem("Robots", "obi-aircraft-drone-medium", railTab("robots"), "main", "robots"),
    railItem("Tasks", "obi-route", railTab("areas"), "main", "areas"),
    railItem("Points", "obi-location", railTab("points"), "main", "points"),
    railItem("History", "obi-history-google", railTab("history"), "main", "history"),
    railItem("Assistant", "obi-com-message-google", railTab("assistant"), "main", "assistant"),
    railItem("Map layers", "obi-chart-layers", () => run("view.layers")),
    railItem("Controls", "obi-help", () => run("help.controls"), "footer"),
  );
  const railItems = rail.querySelectorAll("obc-navigation-item");
  // Panels beside the rail need its width, which the component decides.
  new ResizeObserver(() => document.body.style.setProperty("--ob-rail", `${rail.offsetWidth}px`)).observe(rail);

  // The hamburger menu keeps what isn't a panel.
  const nav = h(
    "obc-navigation-menu",
    { class: "ob-flyout ob-nav", variant: "full" },
    navItem("Alerts", "obi-alert-list", () => toggle("alerts")),
    navItem("Commands", "obi-search", () => run("palette.open"), "footer"),
    navItem("Controls", "obi-help", () => run("help.controls"), "footer"),
    navItem("Controller hints", "obi-joystick", () => run("input.preview"), "footer"),
    navItem("Style: SpiriGCS mockup", "obi-palette-day", () => run("dev.look"), "footer"),
  );

  const alertMenu = h("obc-alert-menu", { class: "ob-flyout ob-alerts", canAckAll: true });
  alertMenu.addEventListener("ack-all-visible-click", () => {
    run("alert.ackAll");
    GCS.ui.update();
  });
  alertMenu.addEventListener("silence-click", () => GCS.ui.toast("Nothing to silence: the mockup has no audible alarms."));
  // "Alert list" opens the mockup's own alert panel, the full list with
  // snapshots; the menu is the quick triage.
  const showList = () => {
    document.body.classList.toggle("ob-alert-list");
    close();
  };
  alertMenu.addEventListener("go-to-alert-list-click", showList);
  alertMenu.addEventListener("alert-list-click", showList);

  const dim = h("obc-brilliance-menu", { class: "ob-flyout ob-dim" });
  // A slider you can drag. The component's default ("buttons") shows the
  // slider for display only and steps it with four buttons, which reads as
  // a slider that doesn't work.
  dim.brightnessInputVariant = "slider";
  dim.addEventListener("palette-changed", (e) => GCS.app.setPalette(e.detail.value));
  dim.addEventListener("brightness-changed", (e) => setBrightness(e.detail.value));

  // Screen brightness can't be set from a page; a black veil stands in.
  const veil = h("div", { id: "ob-veil" });
  function setBrightness(v) {
    S().brightness = v;
    localStorage.setItem("gcs-brightness", v);
    veil.style.opacity = ((100 - v) / 100) * 0.85;
  }
  setBrightness(Number(localStorage.getItem("gcs-brightness") ?? 100));
  dim.brightness = S().brightness;

  const stage = document.getElementById("stage");
  stage.append(rail, nav, alertMenu, dim);
  document.body.append(veil);

  let open = null;
  function toggle(which) {
    open = open === which ? null : which;
    sync();
  }
  function close() {
    open = null;
    sync();
  }
  function sync() {
    nav.hidden = open !== "nav";
    alertMenu.hidden = open !== "alerts";
    dim.hidden = open !== "dim";
    bar.menuButtonActivated = open === "nav";
    bar.dimmingButtonActivated = open === "dim";
    if (open === "alerts") alertKey = "";
    update();
  }
  sync();
  // ?panel=nav|alerts|dim|robots|tasks|points|history|assistant opens one, for links and screenshots.
  const panel = new URLSearchParams(location.search).get("panel");
  if (["nav", "alerts", "dim"].includes(panel)) toggle(panel);
  const TAB = { robots: "robots", tasks: "areas", points: "points", history: "history", assistant: "assistant" }[panel];
  if (TAB) setTimeout(() => GCS.app.rosterTab(TAB));
  stage.addEventListener("pointerdown", (e) => {
    if (open && !e.target.closest(".ob-flyout")) close();
  });
  window.addEventListener(
    "keydown",
    (e) => {
      if (open && e.key === "Escape") {
        close();
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    },
    true,
  );

  // ---- Live state ------------------------------------------------------------------

  const TYPE = { crit: "alarm", warn: "warning", info: "caution" };
  const RANK = { alarm: 0, warning: 1, caution: 2 };

  function alertItems() {
    // The repeat count is part of the key: a flapping alert folds into the
    // row that is already there (see W.alertRules.realert), so the list has to redraw
    // even though no alert was added or acknowledged.
    const key = W.alerts.map((a) => a.id + (a.acked ? "a" : "") + (a.repeats ? "r" + a.repeats : "")).join();
    if (key === alertKey) return;
    alertKey = key;
    alertMenu.replaceChildren();
    for (const a of W.alerts.slice(0, 30)) {
      const type = TYPE[a.level];
      const r = a.robot && W.robot(a.robot);
      const item = h("obc-alert-menu-item", {
        status: a.acked ? "acknowledged" : type === "caution" ? "caution" : "unacknowledged",
        // The count goes first: the row truncates, and that it keeps
        // happening matters more than the last reading in the message.
        title: a.repeats ? `×${a.repeats} · ${a.text}` : a.text,
        description: r ? r.name : a.area ? `Task ${a.area}` : "GCS",
        time: GCS.util.fmtClock(a.t),
        hasTime: true,
      });
      item.append(h("obc-alert-icon", { slot: "alert-icon", type, active: !a.acked, acknowledged: a.acked }));
      item.addEventListener("ack-click", (e) => {
        e.stopPropagation();
        a.acked = true;
        GCS.ui.update();
      });
      item.addEventListener("item-click", () => {
        GCS.app.jumpToAlert(a);
        close();
      });
      alertMenu.append(item);
    }
  }

  function update() {
    const s = S();
    const ob = s.look === "openbridge";
    document.body.classList.toggle("obc-component-size-regular", ob);
    veil.hidden = !ob;
    if (!ob) {
      if (open) close();
      // Back to the mockup's own glyphs.
      for (const e of document.querySelectorAll(".ob-icon")) e.replaceWith(e.dataset.glyph);
      return;
    }
    icons();

    // No page name: SpiriGCS is one page, the panel heading and the remote
    // banner already say where you are, and a changing name shifted the bar.
    ops.replaceChildren(
      h("span", { class: "op me" }, `${s.me} (you)`),
      h("span", { class: "op" }, "HAWK-2"),
      h("span", { class: "op tak" }, "TAK · 3"),
    );
    clock.textContent = GCS.util.fmtClock(W.t);
    if (modalityKey !== s.modality) {
      modalityKey = s.modality;
      modality.textContent = s.modality === "pad" ? "🎮 Controller" : "⌨ Keyboard & mouse";
      modality.title = "Hints follow the last device you used. Click to preview the other.";
      const g = GCS.ui.bindingGlyph(GCS.commands.get("palette.open"));
      cmdKey.replaceChildren(...(g ? [g] : []));
    }

    const unacked = W.alerts.filter((a) => !a.acked);
    const top = unacked.map((a) => TYPE[a.level]).sort((a, b) => RANK[a] - RANK[b])[0];
    alertBtn.nAlerts = unacked.length;
    alertBtn.alertType = top;
    alertBtn.blinking = top === "alarm" || top === "warning";
    if (open === "alerts") alertItems();

    dim.palette = s.palette;
    rail.hidden = s.mode === "remote";
    const shown = s.mode === "overview" && s.showRoster;
    railItems[0].checked = shown && s.rosterTab === "robots";
    railItems[1].checked = shown && s.rosterTab === "areas";
    railItems[2].checked = shown && s.rosterTab === "points";
    railItems[3].checked = shown && s.rosterTab === "history";
    railItems[4].checked = shown && s.rosterTab === "assistant";
    railItems[5].checked = s.layersOpen;
  }

  // OpenBridge icons in place of the mockup's text glyphs, in the panels the
  // mockup renders. Done after each render; a swapped element has no glyph
  // left, so it's skipped next time.
  const ICON = {
    "◎": "obi-visibility-on-google", // watch
    "⇋": "obi-route", // patrol
    "▦": "obi-chart-grid-iec", // survey
    "↝": "obi-track-on", // follow
    "{}": "obi-code-google", // data view, from YAML
    "◆": "obi-target-camera-outlined", // detection
    "▼": "obi-location", // marker
    "×": "obi-close-google",
  };
  function icons() {
    for (const e of document.querySelectorAll("#roster .kind, #roster .card-data, .dv-x")) {
      const name = ICON[e.textContent.trim()];
      if (name) e.replaceChildren(h(name, { class: "ob-icon", "data-glyph": e.textContent.trim() }));
    }
    // The data view's title starts with the task's glyph.
    const head = document.querySelector(".dv-head");
    const t = head?.firstChild;
    if (t?.nodeType === 3) {
      const [g, ...rest] = t.textContent.split(" ");
      if (ICON[g]) t.replaceWith(h(ICON[g], { class: "ob-icon", "data-glyph": g }), " " + rest.join(" "));
    }
  }

  const uiUpdate = GCS.ui.update;
  GCS.ui.update = () => {
    uiUpdate();
    update();
  };
  update();
})();
