import { defineConfig } from "vite";
export default defineConfig({
  server: {
    port: 1420,
    strictPort: true,
    // Build output and the engines: thousands of files that took Vite 30 s to watch.
    watch: { ignored: ["**/src-tauri/**", "**/engine/**", "**/dist/**"] },
    host: process.env.TAURI_DEV_HOST || "127.0.0.1",
  },
});
