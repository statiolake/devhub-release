/**
 * The build's scripts and the test harness are run by Node as they are
 * written, and load some of `src` so: Node drops the types and nothing more.
 * It follows every import by its written name, so one that says `.js` of a
 * file that is `.ts` (as the bundlers and tsc take it), or one of no file at
 * all, ends the first build or every run of the harness; and no typecheck and
 * no other test says so. So Node itself is asked to load each here.
 */

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const REPOSITORY = fileURLToPath(new URL("../../../../", import.meta.url));

/** Where what Node runs as it is written is kept. */
const RUN_BY_NODE = ["scripts", "apps/desktop/scripts", "apps/desktop/test"];

/** A relative import of a TypeScript file, by its written name. */
const TYPESCRIPT = /(?:\bfrom|\bimport|\bimport\()\s*"(\.[^"]+\.tsx?)"/gu;

/** Each of the arguments loaded, one after another, and a line for one that cannot be. */
const LOAD = `
for (const path of process.argv.slice(1))
  try { await import(path); }
  catch (error) { console.log(path + ": " + String(error.message).split("\\n")[0]); }
`;

it("Node loads every module of src its scripts import, as it is written", () => {
  const loaded = new Set(
    RUN_BY_NODE.flatMap((directory) => {
      const from = join(REPOSITORY, directory);
      return readdirSync(from, { recursive: true, encoding: "utf8" })
        .filter((name) => /\.[cm]?js$/u.test(name))
        .filter((name) => !name.split("/").includes("node_modules"))
        .flatMap((name) => {
          const file = join(from, name);
          return Array.from(
            readFileSync(file, "utf8").matchAll(TYPESCRIPT),
            ([, named]) => join(dirname(file), named!),
          );
        });
    }),
  );
  const names = [...loaded].map((path) => relative(REPOSITORY, path));
  expect(names).toContain("apps/desktop/src/main/tar.ts");
  expect(names).toContain("apps/desktop/src/model/profile.ts");
  const ran = spawnSync(
    process.execPath,
    ["--no-warnings", "--input-type=module", "--eval", LOAD, ...loaded],
    { encoding: "utf8", env: { PATH: process.env["PATH"] } },
  );
  expect({ said: ran.stdout, wrong: ran.stderr, code: ran.status }).toEqual({
    said: "",
    wrong: "",
    code: 0,
  });
}, 20_000);
