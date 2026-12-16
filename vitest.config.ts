import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "@tux-select/core/i18n",
        replacement: resolve(
          import.meta.dirname,
          "packages/core/src/i18n/index.ts",
        ),
      },
      {
        find: "@tux-select/core",
        replacement: resolve(import.meta.dirname, "packages/core/src/index.ts"),
      },
      {
        find: "@tux-select/platform-linux/geometry",
        replacement: resolve(
          import.meta.dirname,
          "packages/platform-linux/src/overlay-window/geometry.ts",
        ),
      },
      {
        find: "@tux-select/platform-linux",
        replacement: resolve(
          import.meta.dirname,
          "packages/platform-linux/src/index.ts",
        ),
      },
    ],
  },
  test: {
    include: ["packages/**/src/**/*.test.ts", "apps/**/src/**/*.test.ts"],
  },
});
