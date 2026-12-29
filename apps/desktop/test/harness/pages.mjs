/**
 * How a suite's page is built, into a directory of its own under `out/`.
 * Paths are from the package's root.
 */

import { copyFileSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import * as vite from "vite";

const APP = fileURLToPath(new URL("../..", import.meta.url));

/**
 * `scripts` (`page.tsx` as `page.js`, `page.css`) bundled by esbuild, with
 * their own stylesheets, and the `documents` that load them copied beside.
 */
export async function bundledPages({ scripts, documents, to }) {
  const out = join(APP, to);
  mkdirSync(out, { recursive: true });
  await esbuild.build({
    entryPoints: scripts.map((path) => join(APP, path)),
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
  for (const path of documents)
    copyFileSync(join(APP, path), join(out, basename(path)));
}

/**
 * `pages` (documents by name) built by Vite from the app's own
 * `vite.config.ts`: its base, plugins and worker emission.
 */
export async function appPages({ pages, to }) {
  await vite.build({
    root: APP,
    configFile: join(APP, "vite.config.ts"),
    logLevel: "warn",
    plugins: [
      {
        name: "devhub-test-pages",
        // The config file's `input` names every page of the app; these alone.
        config(config) {
          config.build.rolldownOptions.input = Object.fromEntries(
            Object.entries(pages).map(([name, path]) => [
              name,
              join(APP, path),
            ]),
          );
          config.build.outDir = join(APP, to);
        },
      },
    ],
  });
}
