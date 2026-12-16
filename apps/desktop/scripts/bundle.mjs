import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, "..");
const ROOT_DIR = path.resolve(DESKTOP_DIR, "../..");
const SRC_DIR = path.join(DESKTOP_DIR, "src");
const DIST_DIR = path.join(DESKTOP_DIR, "dist");

const workspaceAlias = {
  "@tux-select/core": path.join(ROOT_DIR, "packages/core/src/index.ts"),
  "@tux-select/core/i18n": path.join(
    ROOT_DIR,
    "packages/core/src/i18n/index.ts",
  ),
  "@tux-select/platform-linux": path.join(
    ROOT_DIR,
    "packages/platform-linux/src/index.ts",
  ),
  "@tux-select/platform-linux/geometry": path.join(
    ROOT_DIR,
    "packages/platform-linux/src/overlay-window/geometry.ts",
  ),
};

const sharedExternals = [
  "electron",
  "@opencode/client",
  "@opencode/client/*",
  "zod",
  "node:*",
];

await rm(DIST_DIR, { recursive: true, force: true });
await mkdir(DIST_DIR, { recursive: true });

await Promise.all([
  build({
    entryPoints: [
      path.join(SRC_DIR, "main.ts"),
      path.join(SRC_DIR, "cli-runtime.ts"),
    ],
    outdir: DIST_DIR,
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    sourcemap: true,
    alias: workspaceAlias,
    external: sharedExternals,
  }),
  build({
    entryPoints: [path.join(SRC_DIR, "preload.cts")],
    outfile: path.join(DIST_DIR, "preload.cjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    sourcemap: true,
    external: ["electron"],
  }),
]);

// Keep test artifacts out of dist/ so npm pack ships only runtime outputs.
await rm(path.join(DIST_DIR, "__tests__"), { recursive: true, force: true });
