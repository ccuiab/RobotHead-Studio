import { defineConfig } from "vite";

// The CAD renderer and the geometry library change independently of the editor.
export default defineConfig({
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
