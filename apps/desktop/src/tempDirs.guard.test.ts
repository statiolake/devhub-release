/**
 * A test's folders are made by `model/temp.testKit.ts`, which removes them:
 * one a test made by itself stayed, and `/tmp` came to hold 270,000 of them.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const DESKTOP = fileURLToPath(new URL("..", import.meta.url));
const OWN = new Set([
  "src/model/temp.testKit.ts",
  "src/tempDirs.guard.test.ts",
]);

const inTests = (file: string): boolean =>
  file.startsWith("test/")
    ? /\.(?:ts|tsx|mjs|cjs|js|sh)$/u.test(file)
    : /\.(?:test|testKit|suite|fixture)\.tsx?$/u.test(file);

it("no test makes a temporary folder but by makeTempDir or makeSocketDir", () => {
  const files = ["src", "test"]
    .flatMap((root) =>
      readdirSync(join(DESKTOP, root), {
        recursive: true,
        encoding: "utf8",
      }).map((file) => `${root}/${file}`),
    )
    .filter((file) => inTests(file) && !OWN.has(file));
  expect(files.length).toBeGreaterThan(1000);
  expect(
    files.filter((file) =>
      (file.endsWith(".sh") ? /\bmktemp\b/u : /\bmkdtemp/u).test(
        readFileSync(join(DESKTOP, file), "utf8"),
      ),
    ),
    "makeTempDir(prefix), or makeSocketDir() where a socket goes (src/model/temp.testKit.ts)",
  ).toEqual([]);
});
