// Entry point. The libraries go on window first (globals.js), then each part
// of the mockup in order. The parts are plain scripts sharing window.GCS, so
// they read top to bottom without import plumbing; the order below is the
// dependency order.

import "./globals.js";
import "maplibre-gl/dist/maplibre-gl.css";
import "../css/gcs.css";
// OpenBridge design system, for the "Dev: style" comparison. Pinned to 1.0.1:
// the last Apache-2.0 release (2.x is AGPL-3.0 for its first 180 days).
import "@oicl/openbridge-webcomponents/dist/openbridge.css";
import "@fontsource/noto-sans/400.css";
import "@fontsource/noto-sans/600.css";
import "../css/openbridge.css";
import "./util.js";
import "./citadel-data.js";
import "./snow-data.js";
import "./world.js";
import "./fpv.js";
import "./pins.js";
import "./codec.js";
import "./map.js";
import "./commands.js";
import "./ui.js";
import "./colors.js";
import "./taskdata.js";
import "./assistant.js";
import "./palette.js";
import "./input.js";
import "./scenarios.js";
import "./app.js";
import "./openbridge.js";
