import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const target = `http://localhost:${process.env.BACKEND_PORT ?? 3000}`;
const proxy = { "/api": target, "/socket.io": { target, ws: true } };

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy },
  preview: { proxy },
  // The server's content security policy blocks data: fonts and scripts, so nothing may be inlined.
  build: { assetsInlineLimit: 0 },
});
