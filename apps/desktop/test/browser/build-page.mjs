/**
 * The browser's test document for `browser-under-electron.mjs`, bundled by
 * esbuild from `page.tsx` into `out/test-browser/page/`, with the
 * document's own stylesheets; and DevHub's tab preload, into
 * `out/test-browser/preload/`.
 */

import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { bundledPages } from "../harness/pages.mjs";

await bundledPages({
  scripts: ["test/browser/page.tsx"],
  documents: ["test/browser/page.html"],
  to: "out/test-browser/page",
});
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
// DevHub's tab preload (`src/preload/tabPage.ts`), bundled as
// `scripts/build-preloads.mjs` bundles it: one whole CommonJS file.
await build({
  entryPoints: [here("../../src/preload/tabPage.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  outfile: here("../../out/test-browser/preload/tabPage.js"),
  logLevel: "warning",
});
