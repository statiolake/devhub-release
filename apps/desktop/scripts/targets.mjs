// Every `<os>-<arch>` DevHub is built for, and those of them it reaches over
// SSH, for the build's scripts: rg is bundled for each, so its pins in
// product.json are the list (`scripts/product_metadata.py` reads the same).
import { readFileSync } from "node:fs";

export const product = JSON.parse(
  readFileSync(new URL("../product.json", import.meta.url), "utf8"),
);
/** Where the app looks for what the build makes, beneath `apps/desktop` (`src/main/shell/appRoot.ts`). */
export const layout = JSON.parse(
  readFileSync(
    new URL("../src/main/shell/layout.json", import.meta.url),
    "utf8",
  ),
);
/** The bundled tools whose row in `layout.json` has `place`: `here`, or `hosts`. */
export const toolsFor = (place) =>
  Object.keys(layout.programs).filter((tool) => layout.programs[tool][place]);
export const TARGETS = Object.keys(product.rgDownloadUrls);
export const HOSTS = TARGETS.filter((target) => target.startsWith("linux-"));
/** What the build's scripts may use without rewriting it: in Node, ours on a host and Electron's own of the same major; in a page, Electron's Chromium or an earlier one. */
export const NODE_TARGET = `node${product.nodeVersion.split(".")[0]}`;
export const PAGE_TARGET = "chrome140";
/** What a folder of CommonJS bundles says of itself beside them: `apps/desktop/package.json` says `"type": "module"`, and Node's `require` would read them as that. */
export const COMMONJS_PACKAGE_JSON = '{ "type": "commonjs" }\n';
