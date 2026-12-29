/**
 * `model/` is what every process shares: main, the pages, the Editor's pure
 * core. A module of it imports only `model/`, so none of them loads another's
 * code by way of it; and the published API's types (`@devhub/api`'s
 * `devhub.d.ts`), which are DevHub's own: a shape an extension sees too is
 * declared there alone, and it is no code to load.
 *
 * `ipc/` is above it: what the processes say to each other is made of the
 * model's shapes. What the model decides by is declared in `model/`; what is
 * read off a message stands beside the message, in `ipc/`; and main makes the
 * messages (`main/shell/snapshotWire.ts`).
 *
 * A page has no Node: a module that names a part of it (`node:net`) is built
 * with nothing in its place, and the page ends as it loads, with nothing
 * drawn. So nothing a page loads may name one, however far down; nor what
 * declares the settings (`configTables/`), which any page may ask what a key
 * may be.
 */

import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  loadedWith,
  relativeImports,
  shippedSources,
  sourceFiles,
  staticImports,
} from "./sourceImports.testKit.js";
import { isTestSupport } from "./testSupport.testKit.js";

/** The published API's declarations, as a path from `src`. */
const API_TYPES = "../../../packages/extension-api/devhub.js";

describe("model/", () => {
  it("imports nothing above it", () => {
    const modules = sourceFiles().filter(
      (path) => path.startsWith("model/") && !isTestSupport(path),
    );
    expect(modules.length).toBeGreaterThan(50);
    expect(
      modules.flatMap((path) =>
        relativeImports(path)
          .filter((target) => !target.startsWith("model/"))
          .filter((target) => target !== API_TYPES)
          .map((target) => `${path} imports ${target}`),
      ),
    ).toEqual([]);
  });
});

/**
 * Each ring of modules that load one another, by the way round it. In a ring,
 * which module runs first is up to whoever loads one of them first, and the
 * others find what it exports not there yet: a page or a process may end as it
 * loads, by an import added far from it.
 */
function rings(from: (path: string) => boolean): string[] {
  const sources = new Map(shippedSources().map((each) => [each.path, each]));
  const done = new Set<string>();
  const found: string[] = [];
  const walk = (path: string, way: readonly string[]): void => {
    const at = way.indexOf(path);
    if (at !== -1) {
      found.push([...way.slice(at), path].join(" -> "));
      return;
    }
    if (done.has(path)) return;
    for (const next of staticImports(sources.get(path)!, (each) =>
      sources.has(each),
    ).values())
      walk(next, [...way, path]);
    done.add(path);
  };
  for (const path of sources.keys()) if (from(path)) walk(path, []);
  return found;
}

describe("model/, ipc/, editor/, main/ and shell/", () => {
  it("load in one order: no two of their modules load each other, however far round", () => {
    expect(
      rings((path) => /^(?:model|ipc|editor|main|shell)\//u.test(path)),
    ).toEqual([]);
  });
});

/** Where the pages' HTML is: beside `src`. */
const DESKTOP = fileURLToPath(new URL("../..", import.meta.url));

/** The module each page's HTML starts, by its path from `src`. */
const PAGES = readdirSync(DESKTOP)
  .filter((name) => name.endsWith(".html"))
  .map((name) => {
    const html = readFileSync(join(DESKTOP, name), "utf8");
    const entry = /<script\b[^>]*\bsrc="\/src\/([^"]+)"/u.exec(html)?.[1];
    if (entry === undefined) throw new Error(`${name} starts no script`);
    return entry;
  });

describe("what a page may load", () => {
  it.each([...PAGES, "model/configTables/index.ts"])(
    "%s: nothing of Node or Electron",
    (entry) => {
      const { modules, others } = loadedWith(entry);
      expect(modules.size).toBeGreaterThan(10);
      expect(
        [...others]
          .filter(
            ([name]) =>
              name.startsWith("node:") ||
              name === "electron" ||
              builtinModules.includes(name),
          )
          .map(([, way]) => way.join(" -> ")),
      ).toEqual([]);
    },
  );
});
