/**
 * A right area alone in a page (`page.html`: drawn as the window's document
 * draws a side region), built by Vite from the app's own `vite.config.ts`
 * with only that entry, into the test's own directory, for `extension-host-under-electron.mjs` (an extension's
 * side tab drawing a `diffView` with the Editor's Monaco).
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
      name: "devhub-side-test-entry",
      // The config file's `input` names every page; this test builds one.
      config(config) {
        config.build.rolldownOptions.input = {
          side: fileURLToPath(new URL("./page.html", import.meta.url)),
        };
        config.build.outDir = fileURLToPath(
          new URL(
            "../../out/test-extension-host/page-host-page",
            import.meta.url,
          ),
        );
      },
    },
  ],
});
