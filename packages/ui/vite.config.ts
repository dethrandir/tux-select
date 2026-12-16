import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: "@tux-select/core/i18n",
        replacement: resolve(
          import.meta.dirname,
          "../core/src/i18n/index.ts",
        ),
      },
      {
        find: "@tux-select/platform-linux/geometry",
        replacement: resolve(
          import.meta.dirname,
          "../platform-linux/src/overlay-window/geometry.ts",
        ),
      },
    ],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
