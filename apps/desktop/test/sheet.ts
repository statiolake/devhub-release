/**
 * A style sheet as the page has it: what it `@import`s from beside it stands
 * in the place of the import, so a rule is found by the sheet a page loads
 * whichever of its parts says it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A relative `path` is from the package, where vitest runs: a test in jsdom has
 * no file URL to go by, its `import.meta.url` being none.
 */
export function readSheet(path: string | URL): string {
  const file = path instanceof URL ? fileURLToPath(path) : path;
  return readFileSync(file, "utf8").replace(
    /^@import "(\.[^"]+)";$/gmu,
    (_, part: string) => readSheet(join(dirname(file), part)),
  );
}

export function stylesheets(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((each) => {
    const path = join(directory, each.name);
    if (each.isDirectory()) return stylesheets(path);
    return each.name.endsWith(".css") ? [path] : [];
  });
}

/** A sheet without its comments, which name what no rule says. */
export function uncommented(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//gu, "");
}

export function declaredTokens(css: string): readonly string[] {
  const declared = uncommented(css).matchAll(
    /(?:^|[;{\s])(--[a-z0-9-]+)\s*:/gu,
  );
  return [...new Set([...declared].map((one) => one[1]!))];
}

export interface SheetRule {
  /** On one line. */
  readonly selector: string;
  readonly body: string;
}

/** The innermost ones, comments dropped. */
export function rulesOf(css: string): readonly SheetRule[] {
  return [...uncommented(css).matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(
    ([, selector = "", body = ""]) => ({
      selector: selector.replace(/\s+/gu, " ").trim(),
      body,
    }),
  );
}

/** Parted at the commas outside brackets. */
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
