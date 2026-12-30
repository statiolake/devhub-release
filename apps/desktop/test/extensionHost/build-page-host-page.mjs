/** The page of `extension-host-under-electron.mjs`. */

import { appPages } from "../harness/pages.mjs";

await appPages({
  pages: { side: "test/extensionHost/page.html" },
  to: "out/test-extension-host/page-host-page",
});
