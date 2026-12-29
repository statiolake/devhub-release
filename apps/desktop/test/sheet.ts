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

/** A rule of a sheet. */
export interface SheetRule {
  /** Its whole selector list, on one line. */
  readonly selector: string;
  readonly body: string;
}

/** Every innermost rule of a sheet, comments dropped. */
export function rulesOf(css: string): readonly SheetRule[] {
  const bare = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  return [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(
    ([, selector = "", body = ""]) => ({
      selector: selector.replace(/\s+/gu, " ").trim(),
      body,
    }),
  );
}

/** The selectors of a rule's head, parted at the commas outside brackets. */
export function selectorsOf(head: string): readonly string[] {
  const found = [""];
  let depth = 0;
  for (const one of head) {
    if ("([".includes(one)) depth += 1;
    if (")]".includes(one)) depth -= 1;
    if (one === "," && depth === 0) found.push("");
    else found[found.length - 1] += one;
  }
  return found.map((one) => one.trim());
}

/** What every rule for `selector`, alone or in a list, says of it, in order. */
export function bodyFor(css: string, selector: string): string {
  const bodies = rulesOf(css)
    .filter((rule) => selectorsOf(rule.selector).includes(selector))
    .map((rule) => rule.body.replace(/\s+/gu, " ").trim());
  if (bodies.length === 0) throw new Error(`no rule for ${selector}`);
  return bodies.join(" ");
}
