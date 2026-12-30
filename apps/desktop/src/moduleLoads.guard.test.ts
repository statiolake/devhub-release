/**
 * Every module a Node-side process may load does load: main, the hosts and the
 * engines, and `model/` and `ipc/`, which the pages load too. A constant that
 * is made while its module loads and reads one that is not there yet (declared
 * further down, or behind a helper that is) ends the process, or the page,
 * before it draws anything; no typecheck says so. Which module is loaded first
 * makes no difference (`model/imports.guard.test.ts`: there is no ring), so one
 * fresh Node loads them all.
 */

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { shippedSources } from "./model/sourceImports.testKit.js";
import { makeTempDir } from "./model/temp.testKit.js";

const SRC = fileURLToPath(new URL(".", import.meta.url));
/** Electron as every test has it: nothing of it is there. */
const ELECTRON = fileURLToPath(
  new URL("../test/stubs/electron.cjs", import.meta.url),
);

/** What does its work as it is loaded, and so is not loaded here: what it imports is. */
const STARTS = /(?:^|\/)(?:entry|main|profilePaths|shimEntry)\.ts$/u;

const LOAD = `
for (const name of (await import("./names.mjs")).default)
  try { await import("./" + name + ".js"); }
  catch (error) { console.log(name + ": " + String(error)); }
process.exit(0);
`;

it("every module of main, the hosts, model/ and ipc/ loads", async () => {
  const names = shippedSources()
    .map(({ path }) => path)
    .filter((path) => /^(?:model|ipc|main|extensionHost)\//u.test(path))
    .filter((path) => path.endsWith(".ts") && !path.endsWith(".d.ts"))
    .filter((path) => !STARTS.test(path))
    .map((path) => path.replace(/\.ts$/u, ""));
  expect(names).toContain("model/ruleCards");
  const out = makeTempDir("devhub-module-loads-");
  await build({
    entryPoints: names.map((name) => join(SRC, `${name}.ts`)),
    outdir: out,
    outbase: SRC,
    bundle: true,
    // A module in one place, as it is in a process.
    splitting: true,
    format: "esm",
    platform: "node",
    alias: { electron: ELECTRON },
    external: ["node-pty"],
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
    },
    logLevel: "silent",
  });
  // For what `require`s it as it runs.
  const electron = join(out, "node_modules", "electron");
  mkdirSync(electron, { recursive: true });
  cpSync(ELECTRON, join(electron, "index.js"));
  writeFileSync(join(out, "package.json"), '{"type":"module"}');
  writeFileSync(
    join(out, "names.mjs"),
    `export default ${JSON.stringify(names)};`,
  );
  writeFileSync(join(out, "load.mjs"), LOAD);
  const ran = spawnSync(process.execPath, ["--no-warnings", "load.mjs"], {
    cwd: out,
    encoding: "utf8",
    env: { PATH: process.env["PATH"], HOME: out },
  });
  expect({ said: ran.stdout, wrong: ran.stderr, code: ran.status }).toEqual({
    said: "",
    wrong: "",
    code: 0,
  });
}, 60_000);
