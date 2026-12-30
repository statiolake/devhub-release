/**
 * The browser's test document for `browser-under-electron.mjs`, and DevHub's
 * tab preload, bundled by esbuild.
 */

import { buildPreload, TAB } from "../../scripts/build-preloads.mjs";
import { bundledPages } from "../harness/pages.mjs";

await bundledPages({
  scripts: ["test/browser/page.tsx"],
  documents: ["test/browser/page.html"],
  to: "out/test-browser/page",
});
await buildPreload(TAB, "out/test-browser/preload");
