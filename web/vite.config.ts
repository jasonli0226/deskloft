import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    // `localhost` could be `::1`, but the Control tab sends its users to 127.0.0.1.
    host: "127.0.0.1",
    port: 5173,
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
});
