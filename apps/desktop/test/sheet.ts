/**
 * A style sheet as the page has it: what it `@import`s from beside it stands
 * in the place of the import, so a rule is found by the sheet a page loads
 * whichever of its parts says it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export function readSheet(path: string | URL): string {
  const file = path instanceof URL ? fileURLToPath(path) : path;
  return readFileSync(file, "utf8").replace(
    /^@import "(\.[^"]+)";$/gmu,
    (_, part: string) => readSheet(join(dirname(file), part)),
  );
}

/** Every style sheet under `directory`, by its path. */
export function stylesheets(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((each) => {
    const path = join(directory, each.name);
    if (each.isDirectory()) return stylesheets(path);
    return each.name.endsWith(".css") ? [path] : [];
  });
}
