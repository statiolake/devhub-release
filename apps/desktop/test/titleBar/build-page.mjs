/**
 * The title bar pages for `title-bar-under-electron.mjs` (`page.tsx`) and
 * `drag-band-under-electron.mjs` (`drag-page.tsx`), bundled by esbuild into
 * `out/test-title-bar/`, with the pages' own stylesheets.
 */

import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const out = here("../../out/test-title-bar/");
mkdirSync(out, { recursive: true });
await build({
  entryPoints: {
    page: here("page.tsx"),
    "drag-page": here("drag-page.tsx"),
  },
  bundle: true,
  outdir: out,
  jsx: "automatic",
  loader: {
    ".svg": "dataurl",
    ".woff2": "dataurl",
    ".webp": "dataurl",
    ".woff": "dataurl",
    ".ttf": "dataurl",
  },
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
});
copyFileSync(here("page.html"), `${out}page.html`);
copyFileSync(here("drag-page.html"), `${out}drag-page.html`);
