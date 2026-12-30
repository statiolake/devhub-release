import { bundledPages } from "../harness/pages.mjs";

await bundledPages({
  scripts: ["test/shellFocus/page.ts"],
  documents: ["test/shellFocus/page.html"],
  to: "out/test-shell-focus",
});
