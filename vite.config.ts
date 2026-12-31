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
          if (id.includes("node_modules/react/") || id.includes("node_modules/react-dom/")) return "react";
          if (id.includes("node_modules/pdfjs-dist/")) return "pdf";
          if (id.includes("node_modules/fflate/")) return "fflate";
        },
      },
    },
  },
});
