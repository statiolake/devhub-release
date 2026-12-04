/**
 * The title bar page for `title-bar-under-electron.mjs`, bundled by esbuild from
 * `page.tsx` into `out/test-title-bar/`, with the page's own stylesheets.
 */

import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const out = here("../../out/test-title-bar/");
mkdirSync(out, { recursive: true });
await build({
  entryPoints: { page: here("page.tsx") },
  bundle: true,
  outdir: out,
  jsx: "automatic",
  loader: {
    ".svg": "dataurl",
    ".woff2": "dataurl",
    ".woff": "dataurl",
    ".ttf": "dataurl",
  },
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
});
copyFileSync(here("page.html"), `${out}page.html`);
