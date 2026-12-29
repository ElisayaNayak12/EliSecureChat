import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const proxy = { "/api": `http://localhost:${process.env.BACKEND_PORT ?? 3000}` };

export default defineConfig({
  plugins: [react()],
  server: { port: 5174, proxy },
  preview: { port: 5174, proxy },
});
