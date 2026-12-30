import { bundledPages } from "../harness/pages.mjs";

await bundledPages({
  scripts: ["test/titleBar/page.tsx", "test/titleBar/drag-page.tsx"],
  documents: ["test/titleBar/page.html", "test/titleBar/drag-page.html"],
  to: "out/test-title-bar",
});
