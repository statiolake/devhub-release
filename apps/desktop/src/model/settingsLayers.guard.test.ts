/**
 * The settings tree's layers are said in one place: `SETTINGS_LAYERS`
 * (`model/workspaceSettings.ts`). Their order was written out by hand in
 * some ten places (comments, the config reference, the agents' skill, the
 * extension API's types), and each was one more to forget when a layer
 * came in under the others. This fails on a source file that names more
 * than one layer's file — that is an order, or a claim about which is
 * written, stated a second time — and on the API's types saying an order
 * that is not the table's.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SETTINGS_LAYERS, settingsFilesInOrder } from "./workspaceSettings.js";
import { isTestSupport } from "./testSupport.testKit.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const API_TYPES = join(
  SRC,
  "..",
  "..",
  "..",
  "packages",
  "extension-api",
  "devhub.d.ts",
);
const OWNER = "model/workspaceSettings.ts";

function sources(): readonly {
  readonly path: string;
  readonly text: string;
}[] {
  const found: { path: string; text: string }[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!/\.(ts|tsx|mts)$/.test(entry.name)) continue;
      if (isTestSupport(entry.name)) continue;
      found.push({
        path: relative(SRC, path).split(sep).join("/"),
        text: readFileSync(path, "utf8"),
      });
    }
  };
  walk(SRC);
  return found;
}

const FILES = SETTINGS_LAYERS.flatMap((layer) =>
  layer.fileName === undefined ? [] : [layer.fileName],
);

describe("the settings tree's layers", () => {
  it("are named together only by SETTINGS_LAYERS", () => {
    const offenders = sources()
      .filter(({ path }) => path !== OWNER)
      .filter(
        ({ text }) => FILES.filter((file) => text.includes(file)).length > 1,
      )
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it("are in the table's order in the extension API's types", () => {
    const types = readFileSync(API_TYPES, "utf8").replace(/\n \* /g, " ");
    expect(types).toContain(settingsFilesInOrder());
  });
});
