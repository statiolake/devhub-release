/**
 * The browser's test document for `browser-under-electron.mjs`, bundled by
 * esbuild from `page.tsx` into `out/test-browser/page/`, with the
 * document's own stylesheets.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const out = here("../../out/test-browser/page/");
mkdirSync(out, { recursive: true });
await build({
  entryPoints: { page: here("page.tsx") },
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
writeFileSync(
  `${out}page.html`,
  `<!doctype html><html><head><meta charset="utf-8"><title>DEVHUB UI</title><link rel="stylesheet" href="page.css"></head><body style="margin:0;width:100vw;height:100vh"><div id="browser-stills"></div><div id="root"></div><script src="page.js"></script></body></html>`,
);
