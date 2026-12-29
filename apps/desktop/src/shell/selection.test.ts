/**
 * What the style says can be selected is what the guard lets be: the two are
 * read side by side, since jsdom knows nothing of `user-select`.
 */

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readSheet, rulesOf, selectorsOf, stylesheets } from "../../test/sheet";
import { SELECTABLE } from "./selection";

/**
 * Where the pages with the guard have their style sheets (`main.tsx`,
 * `drawWindowPage`); the Editor is mounted in the window's (`ShellDocument`).
 */
const GUARDED = [
  "./",
  "../editor/page/",
  "../settings/",
  "../taskManager/",
  "../tokenManager/",
];

describe("the words that can be selected", () => {
  it("are all those the guarded pages' style lets be", () => {
    const styled = GUARDED.flatMap((directory) =>
      stylesheets(fileURLToPath(new URL(directory, import.meta.url))),
    )
      .flatMap((path) => rulesOf(readSheet(path)))
      .filter((rule) => /\buser-select: text\b/u.test(rule.body))
      .flatMap((rule) => selectorsOf(rule.selector));
    expect(styled).toContain(".conversation-selectable");
    expect(new Set(styled)).toEqual(
      new Set(SELECTABLE.filter((one) => one !== "[contenteditable]")),
    );
  });

  it("reach all a selectable place holds: every element inherits, the root and the controls say none", () => {
    const rules = rulesOf(
      readSheet(fileURLToPath(new URL("./styles/tokens.css", import.meta.url))),
    );
    const says = (value: string) =>
      rules
        .filter((rule) =>
          new RegExp(`\\buser-select: ${value}\\b`, "u").test(rule.body),
        )
        .map((rule) => rule.selector);
    expect(says("inherit")).toEqual(["*, *::before, *::after"]);
    expect(says("none")).toEqual([
      ":root",
      'button:not([role="link"]), select',
    ]);
  });
});
