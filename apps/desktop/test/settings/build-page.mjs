import { bundledPages } from "../harness/pages.mjs";

await bundledPages({
  scripts: ["test/settings/page.tsx"],
  documents: ["test/settings/page.html"],
  to: "out/test-settings",
});
