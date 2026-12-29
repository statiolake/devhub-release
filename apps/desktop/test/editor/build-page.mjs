/**
 * The Editor's test page (`page.html`: the Editor mounted alone, as an
 * Editor region mounts it), built by Vite from the app's own
 * `vite.config.ts` (its base, plugins and worker emission) into the test's
 * own directory, for `editor-under-electron.mjs`.
 */

import { appPages } from "../harness/pages.mjs";

await appPages({
  pages: { editor: "test/editor/page.html" },
  to: "out/test-editor/page",
});
