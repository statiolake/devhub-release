/**
 * The Node-side processes as bundles: main, the pty host, the conversation
 * engine and the process host, each one file under `out/bundle/`, with a
 * small loader beside it that Electron starts.
 *
 * Unbundled, main loaded some 430 ES modules (6.6 MB) before its first line
 * ran: one resolve, read, parse and link each. One file is one of each, and
 * the loader turns on Node's compile cache before it, so a second launch
 * does not compile it again either.
 *
 *   out/bundle/main.js               the loader ("main" in package.json)
 *   out/bundle/main/main.js          src/main/main.ts and everything it imports
 *   out/bundle/main/main.js.map      its source map
 *   out/bundle/ptyHost.js            the loader `PTY_HOST_ENTRY` names
 *   out/bundle/ptyHost/entry.js      …and so on for agentEngine, processHost
 *
 * What it does not change:
 *
 * - tsgo still emits the module tree into `out/main`, `out/model` and
 *   `out/ipc` (`build:main`), and it ships: the scripts started by path
 *   (`profilePaths.js`, the Claude SDK bridge) run from it, and the files
 *   the code finds beside itself (`browser/pagePreload.cjs`) are in it.
 * - A module's `import.meta.url` is still its own: each one is rewritten to
 *   the URL of that module's file in the tree, relative to the bundle, so
 *   `new URL("x", import.meta.url)` and `APP_ROOT` (`shell/appRoot.ts`) find
 *   what they found before, in a checkout and in a packaged app alike.
 * - Native and self-locating packages stay outside, loaded by Node as before:
 *   `electron`, `node-pty` (`createRequire`, a `.node` file) and the Claude
 *   Agent SDK (it starts its own CLI from its package directory).
 *
 * Stacks stay readable: each bundle has a source map back to `src/` (no
 * sources inside, so it stays small), and a stack read in these processes
 * names the `src/` lines (`sourceMappedStacks.mjs`, which also says why
 * not Node's own `--enable-source-maps`). Packaging keeps these maps
 * (`ignore_tests` in scripts/package-nightly.py).
 */

import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isBuiltin } from "node:module";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const src = join(root, "src");
const out = join(root, "out");
const bundleDirectory = join(out, "bundle");

/** Each process: its loader's name under `out/bundle`, and its source entry. */
export const ENTRIES = [
  { name: "main", entry: "main/main.ts" },
  { name: "ptyHost", entry: "main/ptyHost/entry.ts" },
  { name: "agentEngine", entry: "main/agentEngine/entry.ts" },
  { name: "processHost", entry: "main/processHost/entry.ts" },
];

const EXTERNAL = ["electron", "node-pty", "@anthropic-ai/claude-agent-sdk"];

// A CommonJS dependency folded into an ES module bundle still calls
// `require` (esbuild's shim throws "Dynamic require of … is not supported"
// without one in scope).
const BANNER = [
  'import { createRequire as __devhubCreateRequire } from "node:module";',
  "const require = __devhubCreateRequire(import.meta.url);",
].join("\n");

/** `src/x/y.ts` → `out/x/y.js`: where tsgo emits a source file. */
function emittedPath(sourcePath) {
  return join(out, relative(src, sourcePath)).replace(
    /\.([cm]?)ts$/,
    (_, kind) => `.${kind}js`,
  );
}

/** Every module keeps its own `import.meta.url` (see the header). */
function ownImportMetaUrl(outputDirectory) {
  return {
    name: "own-import-meta-url",
    setup(esbuild) {
      esbuild.onLoad({ filter: /\.[cm]?ts$/ }, (args) => {
        if (!args.path.startsWith(src + sep)) return undefined;
        const source = readFileSync(args.path, "utf8");
        if (!source.includes("import.meta.url")) return undefined;
        const own = relative(outputDirectory, emittedPath(args.path))
          .split(sep)
          .join("/");
        return {
          contents: source.replaceAll(
            "import.meta.url",
            `new URL(${JSON.stringify(own)}, import.meta.url).href`,
          ),
          loader: "ts",
        };
      });
    },
  };
}

/**
 * Node's builtins through `require`, not `import`. An ES module import of a
 * builtin builds its ES module facade, which reads every export, and some
 * exports are lazy getters that load a module of their own: `node:http`'s
 * `WebSocket` loads all of undici (tens of milliseconds at every launch, for
 * a web server that is off by default). Required, a builtin is the object
 * Node already has, and esbuild reads its properties where they are used.
 */
function builtinsViaRequire() {
  return {
    name: "builtins-via-require",
    setup(esbuild) {
      esbuild.onResolve({ filter: /^node:|^[a-z_]+(\/[a-z_]+)?$/ }, (args) => {
        const name = args.path.replace(/^node:/, "");
        if (!isBuiltin(name)) return undefined;
        // The `require` in the module below: Node's own.
        if (args.namespace === "builtin-require") {
          return { path: `node:${name}`, external: true };
        }
        return { path: `node:${name}`, namespace: "builtin-require" };
      });
      esbuild.onLoad(
        { filter: /.*/, namespace: "builtin-require" },
        (args) => ({
          contents: `module.exports = require(${JSON.stringify(args.path)});`,
          loader: "js",
        }),
      );
    },
  };
}

function loaderSource(name, entry) {
  const bundle = `./${name}/${entry.split("/").pop().replace(/\.ts$/, ".js")}`;
  return `// Generated by scripts/build-main-bundles.mjs: the file Electron starts.
// The compile cache has to be on before the bundle is read, so it is turned
// on here and the bundle imported after.
import module from "node:module";
import { mapStacksOf } from "./sourceMappedStacks.js";

try {
\tmodule.enableCompileCache?.();
} catch {
\t// No cache (say, no writable temporary directory): only slower.
}
const bundle = new URL(${JSON.stringify(bundle)}, import.meta.url).href;
mapStacksOf(bundle);
await import(bundle);
// Written now rather than at exit, which a killed process never reaches.
module.flushCompileCache?.();
`;
}

/** Bundle every entry into `outDir` (`out/bundle`). */
export async function buildMainBundles(outDir = bundleDirectory) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  copyFileSync(
    join(root, "scripts", "sourceMappedStacks.mjs"),
    join(outDir, "sourceMappedStacks.js"),
  );
  for (const { name, entry } of ENTRIES) {
    const outfile = join(
      outDir,
      name,
      entry.split("/").pop().replace(/\.ts$/, ".js"),
    );
    await build({
      entryPoints: [join(src, entry)],
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
      // Electron 43's Node is 24.
      target: "node24",
      tsconfig: join(root, "tsconfig.main.json"),
      external: EXTERNAL,
      banner: { js: BANNER },
      plugins: [ownImportMetaUrl(dirname(outfile)), builtinsViaRequire()],
      sourcemap: "linked",
      sourcesContent: false,
      legalComments: "none",
      logLevel: "warning",
    });
    writeFileSync(join(outDir, `${name}.js`), loaderSource(name, entry));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await buildMainBundles();
}
