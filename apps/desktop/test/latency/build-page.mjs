/**
 * The latency guard's page (`page.html`: a terminal, Monaco and three
 * streaming conversations in one document), built by Vite from the app's own
 * `vite.config.ts` (its base, plugins and worker emission, the render
 * workers' included) into the test's own directory, with the diagrams
 * frame's page, for `latency-under-electron.mjs`.
 */

import { appPages } from "../harness/pages.mjs";

await appPages({
  // Its own, and the diagrams frame the conversations draw Mermaid in.
  pages: {
    latency: "test/latency/page.html",
    "mermaid-frame": "mermaid-frame.html",
  },
  to: "out/test-latency/page",
});
