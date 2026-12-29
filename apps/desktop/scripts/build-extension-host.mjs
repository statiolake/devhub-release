/**
 * The extension host as one file: `out/extension-host/host.js`, bundled from
 * `src/extensionHost/entry.ts` (`docs/extensions.md`, "Hosts and the
 * one RPC").
 *
 * One CommonJS file with nothing beside it to resolve, because the same
 * bytes run in three places: here under Electron as Node, on an SSH host
 * and in a container under the delivered Node, where it is written to
 * `~/.devhub-server/extension-host/<digest>/host.js`
 * (`main/extensionHosts/delivery.ts`). A `package.json` saying
 * `"commonjs"` goes beside it, here and there, so no `"type": "module"`
 * above it (this app's own) and no module-syntax detection decides how
 * Node reads it.
 *
 * `buildExtensionHost(outDir)` is exported for the tests, which bundle a
 * host of their own rather than depend on a build having run.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { COMMONJS_PACKAGE_JSON, layout, NODE_TARGET } from "./targets.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

/** What sits beside `host.js` wherever it is. */
export { COMMONJS_PACKAGE_JSON as HOST_PACKAGE_JSON };

/** Bundle the host into `outDir/host.js`; resolves with that path. */
export async function buildExtensionHost(outDir) {
  mkdirSync(outDir, { recursive: true });
  const outfile = join(outDir, "host.js");
  await build({
    entryPoints: [join(root, "src", "extensionHost", "entry.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    // Electron 44's Node is 24.23; the delivered one is 24.22.
    target: NODE_TARGET,
    logLevel: "warning",
    legalComments: "none",
  });
  writeFileSync(join(outDir, "package.json"), COMMONJS_PACKAGE_JSON);
  return outfile;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await buildExtensionHost(join(root, layout.built.extensionHost));
}
