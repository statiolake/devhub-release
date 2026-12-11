/**
 * The stand-in document for `shell-focus-under-electron.mjs`, bundled by
 * esbuild from `page.ts` into `out/test-shell-focus/`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const out = here("../../out/test-shell-focus/");
mkdirSync(out, { recursive: true });
await build({
  entryPoints: { page: here("page.ts") },
  bundle: true,
  outdir: out,
  logLevel: "warning",
});
writeFileSync(
  `${out}page.html`,
  `<!doctype html><meta charset="utf-8"><body style="margin:0;height:100vh"><script src="page.js"></script></body>`,
);
