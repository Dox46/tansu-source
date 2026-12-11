import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  clearScreen: false,
  // pdf.js data (character maps, standard fonts), built into the PDF preview.
  assetsInclude: ["**/*.bcmap", "**/*.pfb"],
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/target/**"] } },
  build: {
    target: "es2022",
    outDir: "dist",
    rollupOptions: { input: { main: "index.html", launcher: "launcher.html", peek: "peek.html", notch: "notch.html" } },
  },
});
