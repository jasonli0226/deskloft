import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    // `localhost` could be `::1`, but the Control tab sends its users to 127.0.0.1.
    host: "127.0.0.1",
    port: 5173,
    // The same as `src/framing.rs`, so that other pages cannot embed the loft here either.
    headers: {
      "Content-Security-Policy": "frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
    },
    proxy: {
      // Keeps `Host` as the browser sent it, so that it still matches `Origin`.
      "/api": {
        target: "http://127.0.0.1:4517",
        changeOrigin: false,
      },
      "/ws": {
        target: "ws://127.0.0.1:4517",
        ws: true,
      },
    },
  },
  build: {
    // Three.js core alone is ~690 kB minified; app and other vendor chunks stay well under 500 kB.
    chunkSizeWarningLimit: 750,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("/three/")) return "three";
          if (id.includes("/@react-three/")) return "r3f";
          if (
            id.includes("/react/") ||
            id.includes("/react-dom/") ||
            id.includes("/scheduler/")
          ) {
            return "react";
          }
        },
      },
    },
  },
});
