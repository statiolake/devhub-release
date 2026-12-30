/** The latency guard's page. */

import { appPages } from "../harness/pages.mjs";

await appPages({
  // The conversations draw Mermaid in the diagrams frame.
  pages: {
    latency: "test/latency/page.html",
    "mermaid-frame": "mermaid-frame.html",
  },
  to: "out/test-latency/page",
});
