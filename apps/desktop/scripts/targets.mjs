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
