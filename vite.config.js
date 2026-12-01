import { defineConfig } from "vite";

// Relative asset paths, so the build works under any subpath
// (GitHub Pages serves it at /SpiriGCS-mockups/).
export default defineConfig({
  base: "./",
});
