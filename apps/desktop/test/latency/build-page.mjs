/**
 * The latency guard's page (`page.html`: a terminal, Monaco and three
 * streaming conversations in one document), built by Vite from the app's own
 * `vite.config.ts` (its base, plugins and worker emission, the render
 * workers' included) into the test's own directory, with the diagrams
 * frame's page, for `latency-under-electron.mjs`.
 */

import { fileURLToPath } from "node:url";
import { build } from "vite";

const APP = fileURLToPath(new URL("../..", import.meta.url));

await build({
  root: APP,
  configFile: fileURLToPath(new URL("../../vite.config.ts", import.meta.url)),
  logLevel: "warn",
  plugins: [
    {
      name: "devhub-latency-test-entry",
      // The config file's `input` names every page; this test builds its
      // own and the diagrams frame the conversations draw Mermaid in.
      config(config) {
        config.build.rolldownOptions.input = {
          latency: fileURLToPath(new URL("./page.html", import.meta.url)),
          "mermaid-frame": fileURLToPath(
            new URL("../../mermaid-frame.html", import.meta.url),
          ),
        };
        config.build.outDir = fileURLToPath(
          new URL("../../out/test-latency/page", import.meta.url),
        );
      },
    },
  ],
});
