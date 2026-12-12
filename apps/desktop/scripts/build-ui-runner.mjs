/**
 * The UI part runner (`docs/editor-extensions.md`, "Hosts and the one RPC";
 * the `ui` part runner): `out/ui-runner/`, served to its hidden renderer by
 * `main/extensions/uiRunner.ts` with `UI_RUNNER_CSP` on every response.
 *
 * - `index.html`, which loads `runner.js` (the page, `src/extensionUiRunner/runner.ts`);
 * - `worker.js`, each `ui` part's Worker, with `@devhub/api` and the std it
 *   provides bundled in;
 * - `preload.js`, the port bridge: CommonJS for a sandboxed preload, whole
 *   (no chunk a sandboxed preload could not `require`).
 *
 * `buildUiRunner(outDir)` is exported for the tests, which build their own.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = join(root, "src", "extensionUiRunner");

const INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>DevHub UI part runner</title>
    <script src="runner.js"></script>
  </head>
  <body></body>
</html>
`;

/** Build the runner into `outDir`; resolves with `outDir`. */
export async function buildUiRunner(outDir) {
  mkdirSync(outDir, { recursive: true });
  const common = {
    bundle: true,
    logLevel: "warning",
    legalComments: "none",
    // Within Electron 44's Chromium (152).
    target: "chrome140",
  };
  await build({
    ...common,
    entryPoints: [join(source, "runner.ts")],
    outfile: join(outDir, "runner.js"),
    platform: "browser",
    format: "iife",
  });
  await build({
    ...common,
    entryPoints: [join(source, "worker.ts")],
    outfile: join(outDir, "worker.js"),
    platform: "browser",
    format: "iife",
  });
  await build({
    ...common,
    entryPoints: [join(source, "preload.ts")],
    outfile: join(outDir, "preload.js"),
    platform: "node",
    format: "cjs",
    external: ["electron"],
  });
  writeFileSync(join(outDir, "index.html"), INDEX_HTML);
  // `preload.js` is CommonJS under this app's `"type": "module"`.
  writeFileSync(join(outDir, "package.json"), '{ "type": "commonjs" }\n');
  return outDir;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await buildUiRunner(join(root, "out", "ui-runner"));
}
