/**
 * The sandboxed pages (`src/main/sandboxedPage.ts`), each a directory of
 * `out/` served to its hidden renderer:
 *
 * - `out/ui-runner/`, the UI part runner (`docs/extensions.md`, "Hosts and
 *   the one RPC"), of `src/extensionUiRunner/`: each `ui` part's Worker has
 *   `@devhub/api` and the std it provides bundled in;
 * - `out/browser-script/`, a `browser run` script's page (`docs/browser.md`,
 *   "How Agents drive it: a script"), of `src/browserScript/`.
 *
 * In each: `index.html`, which loads `page.js`; `worker.js`, its Workers'
 * script; and `preload.js`, the bridge they share (`src/sandboxedPage/`):
 * CommonJS for a sandboxed preload, whole (no chunk a sandboxed preload
 * could not `require`).
 *
 * `buildUiRunner(outDir)` and `buildBrowserScript(outDir)` are exported for
 * the tests, which build their own.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { COMMONJS_PACKAGE_JSON, layout, PAGE_TARGET } from "./targets.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = join(root, "src");

const indexHtml = (title) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>${title}</title>
    <script src="page.js"></script>
  </head>
  <body></body>
</html>
`;

/** Build one page into `outDir`; resolves with `outDir`. */
async function buildSandboxedPage(outDir, { title, page, worker }) {
  mkdirSync(outDir, { recursive: true });
  const bundle = (entry, name, options) =>
    build({
      bundle: true,
      logLevel: "warning",
      legalComments: "none",
      // Within Electron 44's Chromium (152).
      target: PAGE_TARGET,
      entryPoints: [join(source, entry)],
      outfile: join(outDir, name),
      ...options,
    });
  const browser = { platform: "browser", format: "iife" };
  await bundle(page, "page.js", browser);
  await bundle(worker, "worker.js", browser);
  await bundle("sandboxedPage/preload.ts", "preload.js", {
    platform: "node",
    format: "cjs",
    external: ["electron"],
  });
  writeFileSync(join(outDir, "index.html"), indexHtml(title));
  // `preload.js` is CommonJS under this app's `"type": "module"`.
  writeFileSync(join(outDir, "package.json"), COMMONJS_PACKAGE_JSON);
  return outDir;
}

export const buildUiRunner = (outDir) =>
  buildSandboxedPage(outDir, {
    title: "DevHub UI part runner",
    page: "extensionUiRunner/runner.ts",
    worker: "extensionUiRunner/worker.ts",
  });

export const buildBrowserScript = (outDir) =>
  buildSandboxedPage(outDir, {
    title: "DevHub browser script",
    page: "browserScript/page.ts",
    worker: "browserScript/worker.ts",
  });

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await buildUiRunner(join(root, layout.built.uiRunner));
  await buildBrowserScript(join(root, layout.built.browserScript));
}
