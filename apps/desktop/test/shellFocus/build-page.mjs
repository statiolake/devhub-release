/**
 * The stand-in document for `shell-focus-under-electron.mjs`, bundled by
 * esbuild from `page.ts` into `out/test-shell-focus/`.
 */

import { bundledPages } from "../harness/pages.mjs";

await bundledPages({
  scripts: ["test/shellFocus/page.ts"],
  documents: ["test/shellFocus/page.html"],
  to: "out/test-shell-focus",
});
