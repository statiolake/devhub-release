/**
 * The title bar pages for `title-bar-under-electron.mjs` (`page.tsx`) and
 * `drag-band-under-electron.mjs` (`drag-page.tsx`), bundled by esbuild into
 * `out/test-title-bar/`, with the pages' own stylesheets.
 */

import { bundledPages } from "../harness/pages.mjs";

await bundledPages({
  scripts: ["test/titleBar/page.tsx", "test/titleBar/drag-page.tsx"],
  documents: ["test/titleBar/page.html", "test/titleBar/drag-page.html"],
  to: "out/test-title-bar",
});
