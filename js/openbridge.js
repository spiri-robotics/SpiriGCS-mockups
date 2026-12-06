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

(function () {
  const W = GCS.world;
  const S = () => GCS.state;
  const run = (id) => GCS.commands.run(id);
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
  const ops = h("div", { slot: "command-button", class: "ob-ops" });
  const alertBtn = h("obc-alert-button", { slot: "alerts", counter: true, type: "normal" });
  alertBtn.addEventListener("click-alert", () => toggle("alerts"));
  const clock = h("div", { slot: "clock", class: "ob-clock" });

  const bar = h(
    "obc-top-bar",
    { id: "ob-topbar", appTitle: "SpiriGCS", pageName: "Fleet", showDimmingButton: true, showClock: true, showUserButton: true, showAppIcon: true },
    h("obi-aircraft-drone-medium", { slot: "app-icon" }),
    cmdBtn,
    ops,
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
  const nav = h(
    "obc-navigation-menu",
    { class: "ob-flyout ob-nav", variant: "full" },
    navItem("Robots", "obi-aircraft-drone-medium", tab("robots")),
    navItem("Tasks", "obi-route", tab("areas")),
    navItem("Points", "obi-location", tab("points")),
    navItem("Map layers", "obi-chart-layers", () => run("view.layers")),
    navItem("Alerts", "obi-alert-list", () => toggle("alerts")),
    navItem("Commands", "obi-search", () => run("palette.open"), "footer"),
    navItem("Controls", "obi-help", () => run("help.controls"), "footer"),
    navItem("Controller hints", "obi-joystick", () => run("input.preview"), "footer"),
    navItem("Style: SpiriGCS mockup", "obi-palette-day", () => run("dev.look"), "footer"),
  );
  const navItems = nav.querySelectorAll("obc-navigation-item");

  const alertMenu = h("obc-alert-menu", { class: "ob-flyout ob-alerts", canAckAll: true });
  alertMenu.addEventListener("ack-all-visible-click", () => {
    run("alert.ackAll");
    GCS.ui.update();
  });

  const dim = h("obc-brilliance-menu", { class: "ob-flyout ob-dim" });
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
  stage.append(nav, alertMenu, dim);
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
  // ?panel=nav|alerts|dim opens one, for links and screenshots.
  const panel = new URLSearchParams(location.search).get("panel");
  if (["nav", "alerts", "dim"].includes(panel)) toggle(panel);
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
  let alertKey = "";

  function alertItems() {
    const key = W.alerts.map((a) => a.id + (a.acked ? "a" : "")).join();
    if (key === alertKey) return;
    alertKey = key;
    alertMenu.replaceChildren();
    for (const a of W.alerts.slice(0, 30)) {
      const type = TYPE[a.level];
      const r = a.robot && W.robot(a.robot);
      const item = h("obc-alert-menu-item", {
        status: a.acked ? "acknowledged" : type === "caution" ? "caution" : "unacknowledged",
        title: a.text,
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
      return;
    }

    // Page name: where you are, as the mode chip said it.
    if (s.mode === "remote") {
      const r = W.robot(s.possessed);
      bar.pageName = `${s.observing ? "Observing" : s.camOnly ? "Camera" : "Remote"} · ${r.name}`;
    } else bar.pageName = { robots: "Robots", areas: "Tasks", points: "Points" }[s.rosterTab] ?? "Fleet";

    ops.replaceChildren(
      h("span", { class: "op me" }, `${s.me} (you)`),
      h("span", { class: "op" }, "HAWK-2"),
      h("span", { class: "op tak" }, "TAK · 3"),
    );
    clock.textContent = GCS.util.fmtClock(W.t);

    const unacked = W.alerts.filter((a) => !a.acked);
    const top = unacked.map((a) => TYPE[a.level]).sort((a, b) => RANK[a] - RANK[b])[0];
    alertBtn.nAlerts = unacked.length;
    alertBtn.alertType = top;
    alertBtn.blinking = top === "alarm" || top === "warning";
    if (open === "alerts") alertItems();

    dim.palette = s.palette;
    navItems[0].checked = s.mode === "overview" && s.rosterTab === "robots";
    navItems[1].checked = s.mode === "overview" && s.rosterTab === "areas";
    navItems[2].checked = s.mode === "overview" && s.rosterTab === "points";
    navItems[3].checked = s.layersOpen;
  }

  const uiUpdate = GCS.ui.update;
  GCS.ui.update = () => {
    uiUpdate();
    update();
  };
  update();
})();
