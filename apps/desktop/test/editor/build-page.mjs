/**
 * The Editor's test page (`page.html`: the Editor mounted alone, as an
 * Editor region mounts it), built by Vite from the app's own
 * `vite.config.ts` (its base, plugins and worker emission) into the test's
 * own directory, for `editor-under-electron.mjs`.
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
      name: "devhub-editor-test-entry",
      // The config file's `input` names every page; this test builds one.
      config(config) {
        config.build.rolldownOptions.input = {
          editor: fileURLToPath(new URL("./page.html", import.meta.url)),
        };
        config.build.outDir = fileURLToPath(
          new URL("../../out/test-editor/page", import.meta.url),
        );
      },
    },
  ],
});
