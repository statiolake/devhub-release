/** The Editor's test page for `editor-under-electron.mjs`. */

import { appPages } from "../harness/pages.mjs";

await appPages({
  pages: { editor: "test/editor/page.html" },
  to: "out/test-editor/page",
});
