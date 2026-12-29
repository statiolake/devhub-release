/**
 * A right area alone in a page (`page.html`: drawn as the window's document
 * draws a side region), built by Vite from the app's own `vite.config.ts`
 * with only that entry, into the test's own directory, for `extension-host-under-electron.mjs` (an extension's
 * side tab drawing a `diffView` with the Editor's Monaco).
 */

import { appPages } from "../harness/pages.mjs";

await appPages({
  pages: { side: "test/extensionHost/page.html" },
  to: "out/test-extension-host/page-host-page",
});
