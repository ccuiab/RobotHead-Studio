import { defineConfig } from "vite";
import { firmware } from "./scripts/firmware";
import { existsSync } from "node:fs";

// The CAD renderer and the geometry library change independently of the editor.
export default defineConfig({
  define: { __FIRMWARE__: JSON.stringify(firmware), __HAS_CAD__: existsSync("public/models/robot_head.glb") },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.endsWith("/three/build/three.core.js")) return "geometry";
          if (id.includes("/node_modules/three/")) return "viewport";
        },
      },
    },
  },
});
