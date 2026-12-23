// Bundles the ui part into dist/ui.js and packs devhub-extension.tgz, as an
// extension's own build does. `esbuild` is found from where it is run.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { build } = createRequire(join(process.cwd(), "package.json"))("esbuild");
await build({
  entryPoints: { ui: join(here, "src/ui.ts") },
  outdir: join(here, "dist"),
  bundle: true,
  platform: "neutral",
  format: "cjs",
  target: "es2022",
  external: ["@devhub/api", "@devhub/api/*"],
  logLevel: "warning",
});
const out = process.argv[2];
if (out !== undefined)
  execFileSync("tar", [
    "-czf",
    out,
    "-C",
    here,
    "manifest.json",
    "dist",
    "page",
  ]);
