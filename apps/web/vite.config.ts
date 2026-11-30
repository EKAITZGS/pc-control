import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev, /api goes to `wrangler dev`; in production the Worker serves both the app and /api (same origin).
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8787", "/health": "http://127.0.0.1:8787" } },
});
