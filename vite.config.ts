import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tcadBridge } from "./src/bridge/vitePlugin";
import { pdfFiles } from "./tools/pdfFiles";

export default defineConfig({
  plugins: [react(), tailwindcss(), tcadBridge(), pdfFiles()],
  // Relative asset URLs: the same build works at any path — GitHub Pages
  // (https://<user>.github.io/temaricad/) and inside the Tauri app.
  base: "./",
  clearScreen: false,
  // Tauri expects a fixed port and loopback only.
  server: { host: "127.0.0.1", port: 5183, strictPort: true },
  preview: { host: "127.0.0.1", port: 5184, strictPort: true },
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, "/");
          if (norm.includes("node_modules/react/") || norm.includes("node_modules/react-dom/")) return "react";
          if (norm.includes("node_modules/pdfjs-dist/")) return "pdf";
          if (norm.includes("node_modules/fflate/")) return "fflate";
          if (norm.includes("/src/kernel/")) return "kernel";
          if (norm.includes("/src/api/commands/")) return "commands";
          if (norm.includes("/src/io/")) return "io";
        },
      },
    },
  },
});
