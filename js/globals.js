// The two libraries, as globals for the rest of the mockup.
import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
// Military symbols (MIL-STD-2525 / APP-6) for the contact-pin HUD.
import * as milsymbol from "milsymbol";
// Tasks are shown, copied and edited as YAML (js/taskdata.js).
import * as YAML from "yaml";
// MapLibre finds its worker next to its own module, which bundling breaks;
// Vite bundles the worker on its own and gives its URL (as debug-map does).
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

maplibregl.setWorkerUrl(workerUrl);
window.maplibregl = maplibregl;
window.THREE = THREE;
window.ms = milsymbol.default ?? milsymbol;
window.YAML = YAML;
