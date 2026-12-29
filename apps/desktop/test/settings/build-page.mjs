/**
 * The Settings page for `settings-under-electron.mjs`, bundled by esbuild from
 * `page.tsx` into `out/test-settings/`, with the page's own stylesheets.
 */

import { bundledPages } from "../harness/pages.mjs";

await bundledPages({
  scripts: ["test/settings/page.tsx"],
  documents: ["test/settings/page.html"],
  to: "out/test-settings",
});
