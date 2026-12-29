#!/usr/bin/env node
/**
 * The vitest files a change can affect, for `scripts/test-local.sh --changed`.
 *
 *   node scripts/related-tests.mjs <changed path, from the repository root>...
 *
 * Prints the test files (from apps/desktop) that are changed themselves or
 * reach a changed file through their imports, one per line; or `ALL` when a
 * change reaches every test (the vitest config, a setup file, a stub, the
 * lockfile). Quicker than `vitest related`, which transforms every test's
 * whole graph first: this reads each source once and follows every relative
 * string literal that names a file (`import`, `vi.mock`, `new URL`, …), so it
 * errs on the side of running more. A file found by a path built at run time
 * (`join(SRC, "x.css")`) is caught by its name appearing in the test's
 * sources, not by its path. The full run is still the check: this is for the
 * loop between edits.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { TEST_FILE } from "../test/testFiles.ts";

const DESKTOP = resolve(fileURLToPath(new URL("..", import.meta.url)));
const REPO = resolve(DESKTOP, "../..");
const API = join(REPO, "packages/extension-api");

/** Changes that reach every test file. */
const EVERYTHING = [
  "apps/desktop/vite.config.ts",
  "apps/desktop/package.json",
  "apps/desktop/test/freshModules.ts",
  "apps/desktop/test/sharedProcess.ts",
  "apps/desktop/test/sharedPage.ts",
  "apps/desktop/test/testFiles.ts",
  "apps/desktop/test/tmuxSockets.ts",
  "apps/desktop/test/stubs/",
  "apps/desktop/tsconfig",
  "pnpm-lock.yaml",
  "package.json",
];

const CODE = /\.(?:[cm]?[jt]sx?)$/u;

const changed = process.argv.slice(2);
if (
  changed.some((file) =>
    EVERYTHING.some((one) => file === one || file.startsWith(one)),
  )
) {
  console.log("ALL");
  process.exit(0);
}

/** Every source file under the roots, absolute. */
function walk(directory, into) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "out") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path, into);
    else if (CODE.test(entry.name)) into.push(path);
  }
  return into;
}
const sources = [
  ...walk(join(DESKTOP, "src"), []),
  ...walk(join(DESKTOP, "test"), []),
  ...(existsSync(API) ? walk(API, []) : []),
];

const isFile = (path) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** What a relative specifier from `from` names, if it is a file. */
function resolveSpecifier(from, specifier) {
  const base = resolve(dirname(from), specifier.replace(/[?#].*$/u, ""));
  const candidates = [base];
  if (/\.[cm]?js$/u.test(base)) {
    const stem = base.replace(/\.([cm]?)js$/u, "");
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`);
  }
  for (const extension of [".ts", ".tsx", ".js", ".mjs", ".json"]) {
    candidates.push(base + extension, join(base, `index${extension}`));
  }
  return candidates.find(isFile);
}

/** dependency → the files that name it. */
const dependents = new Map();
const texts = new Map();
const edge = (from, to) => {
  if (!dependents.has(to)) dependents.set(to, new Set());
  dependents.get(to).add(from);
};
const RELATIVE = /(["'`])(\.{1,2}\/[^"'`\n$]*)\1/gu;
const PACKAGE = /["']@devhub\/api(?:\/[^"']*)?["']/u;
for (const file of sources) {
  const text = readFileSync(file, "utf8");
  texts.set(file, text);
  for (const match of text.matchAll(RELATIVE)) {
    const target = resolveSpecifier(file, match[2]);
    if (target) edge(file, target);
  }
  if (PACKAGE.test(text)) edge(file, API);
}

const seeds = new Set();
for (const path of changed) {
  const absolute = resolve(REPO, path);
  if (absolute.startsWith(`${API}/`) || absolute === API) {
    seeds.add(API);
    seeds.add(absolute);
  } else if (absolute.startsWith(`${DESKTOP}/`)) {
    seeds.add(absolute);
    // A file reached by a path built at run time: whatever names it.
    if (!CODE.test(absolute) || absolute.endsWith(".mjs")) {
      const name = basename(absolute);
      for (const [file, text] of texts) {
        if (text.includes(name)) seeds.add(file);
      }
    }
  }
}

const reached = new Set(seeds);
const queue = [...seeds];
while (queue.length > 0) {
  const file = queue.pop();
  for (const from of dependents.get(file) ?? []) {
    if (!reached.has(from)) {
      reached.add(from);
      queue.push(from);
    }
  }
}

for (const file of [...reached].sort()) {
  if (file.startsWith(`${DESKTOP}/`) && TEST_FILE.test(file) && isFile(file)) {
    console.log(relative(DESKTOP, file));
  }
}
