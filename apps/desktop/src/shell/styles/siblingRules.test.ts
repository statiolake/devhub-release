/*
 * No rule that every change to the page has to be asked about: no sibling
 * rule between two `*`s, and no `:has()` on the page itself or on anything.
 *
 * A selector like `.picker > * + *` puts every element of the page under a
 * rule whose sibling invalidation Blink cannot narrow, and an element
 * inserted into or removed from any parent then restyles all of that
 * parent's children. On a page that grows — a GUI Agent's transcript, its
 * thousands of entries — that was 25–45 ms of style and layout per entry
 * added (docs/decisions/processes.md, record 3). `:not(:first-child)` says the same
 * and invalidates only the old and the new first child.
 *
 * `:root:has(…)`, `body:has(…)` and a bare `:has(…)` make each element put
 * in, taken out or marked anywhere restyle the page's root and every
 * ancestor on the way: with one of each, the styles of a split took 10 ms
 * where they take 5. What is styled by what it holds is named by its class or
 * its tag.
 */

import { readFileSync } from "node:fs";

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stylesheets } from "../../../test/sheet";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The compounds `:has()` stands on, comments apart. */
function holders(css: string): string[] {
  return [
    ...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^\s>+~,{};]*):has\(/g),
  ].map(([, holder]) => holder!);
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
      // Comments may name the rule they replace.
      const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      return [...css.matchAll(/\*\s*[+~]\s*\*/g)].map(
        ([rule]) => `${path.slice(ROOT.length)}: ${rule}`,
      );
    });
    expect(offending).toEqual([]);
  });
});
