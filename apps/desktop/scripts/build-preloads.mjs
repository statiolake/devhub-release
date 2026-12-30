/**
 * One preload bundle per window.
 *
 * A preload is one CommonJS file with no module resolver behind it (a
 * sandboxed one has none at all) — so each of these is a bundle, not a tsc emit, and each has to be *whole*. That is why
 * this is one build per window rather than one build with an entry each: a multi-entry
 * build hoists what the entries share into a chunk, and a chunk is a `require`
 * a sandboxed preload cannot answer. The pages share `preload/bridge.ts` as
 * source and never as a file.
 *
 * Which preload a window is loaded with is what decides what its page can
 * spell — see `ipc/contract.ts` and `main/shell/bootstrapShell.ts`.
 *
 * `buildPreload` is exported for the browser's test, which builds a tab's.
 */

import { fileURLToPath, pathToFileURL } from "node:url";
import { writeFileSync } from "node:fs";
import { build } from "vite";
import { COMMONJS_PACKAGE_JSON, layout } from "./targets.mjs";

const PAGES = [
  "shell",
  "settings",
  "taskManager",
  "tokenManager",
  "pageOverlay",
];
// Not a page of DevHub's: a browser tab's page, somebody else's document,
// whose one preload gives it back Chromium's own `prompt`
// (`src/preload/tabPage.ts`, `main/browser/pagePolicy.ts`).
export const TAB = "tabPage";
const root = fileURLToPath(new URL("..", import.meta.url));

/** Bundles `src/preload/<page>.ts` into `outDir` (beneath `apps/desktop`), which `clears` empties first. */
export const buildPreload = (page, outDir, clears = false) =>
  build({
    root,
    configFile: false,
    logLevel: "warn",
    build: {
      outDir,
      emptyOutDir: clears,
      lib: {
        entry: `src/preload/${page}.ts`,
        formats: ["cjs"],
        fileName: () => `${page}.js`,
      },
      rolldownOptions: {
        external: ["electron"],
        // The sources are ES modules, so strict: a CommonJS file is so only
        // where it says it is.
        output: { strict: true },
      },
      minify: false,
    },
  });

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  // Cleared once, by the first build; the rest add to it.
  for (const [index, page] of [...PAGES, TAB].entries())
    await buildPreload(page, layout.built.preloads, index === 0);
  // A renderer that loads its preload with Node's `require` (an unsandboxed one)
  // fails on the first `require` of one read as an ES module.
  writeFileSync(
    `${root}/${layout.built.preloads}/package.json`,
    COMMONJS_PACKAGE_JSON,
  );
}
