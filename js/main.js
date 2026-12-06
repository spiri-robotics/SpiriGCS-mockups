// Entry point. The libraries go on window first (globals.js), then each part
// of the mockup in order. The parts are plain scripts sharing window.GCS, so
// they read top to bottom without import plumbing; the order below is the
// dependency order.

import "./globals.js";
import "maplibre-gl/dist/maplibre-gl.css";
import "../css/gcs.css";
import "./util.js";
import "./citadel-data.js";
import "./world.js";
import "./fpv.js";
import "./pins.js";
import "./codec.js";
import "./map.js";
import "./commands.js";
import "./ui.js";
import "./taskdata.js";
import "./palette.js";
import "./input.js";
import "./app.js";
