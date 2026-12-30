/*
 * No rule that every change to the page has to be asked about
 * (`docs/decisions/processes.md`, record 3).
 *
 * A sibling rule between two `*`s has an element put in or taken out restyle
 * all of its parent's children. `:not(:first-child)` says the same and
 * invalidates only the old and the new first child.
 *
 * `:root:has(…)`, `body:has(…)` and a bare `:has(…)` make each element put in,
 * taken out or marked anywhere restyle the page's root and every ancestor on
 * the way: with one of each, the styles of a split took 10 ms where they take
 * 5. What is styled by what it holds is named by its class or its tag.
 */

import { readFileSync } from "node:fs";

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stylesheets, uncommented } from "../../../test/sheet";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The compounds `:has()` stands on. */
function holders(css: string): string[] {
  return [...uncommented(css).matchAll(/([^\s>+~,{};]*):has\(/g)].map(
    ([, holder]) => holder!,
  );
}
const named = (holder: string) =>
  /^(?:[a-z]|.*\.[\w-])/.test(holder) && !/^(?::root|html|body)/.test(holder);

describe("rules of what an element holds", () => {
  it("are said of a class or a tag, never of the page or of anything", () => {
    const offending = stylesheets(ROOT).flatMap((path) =>
      holders(readFileSync(path, "utf8"))
        .filter((holder) => !named(holder))
        .map((holder) => `${path.slice(ROOT.length)}: ${holder}:has(`),
    );
    expect(offending).toEqual([]);
  });

  it.each([":root:has(a)", "body:has(a)", ":has(> a)", "x > *:has(a)"])(
    "refuses %s",
    (rule) => {
      expect(holders(rule).every(named)).toBe(false);
    },
  );
});

describe("sibling rules", () => {
  it("never join two universal compounds", () => {
    const offending = stylesheets(ROOT).flatMap((path) => {
      const css = uncommented(readFileSync(path, "utf8"));
      return [...css.matchAll(/\*\s*[+~]\s*\*/g)].map(
        ([rule]) => `${path.slice(ROOT.length)}: ${rule}`,
      );
    });
    expect(offending).toEqual([]);
  });
});
