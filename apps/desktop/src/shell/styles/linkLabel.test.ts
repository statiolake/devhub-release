/*
 * A link's underline marks its label alone (`docs/design-language.md`, "Status,
 * flag, place chip, item link").
 */
import { readFileSync } from "node:fs";

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { rulesOf, selectorsOf, stylesheets } from "../../../test/sheet";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

function decorations(): { selector: string; value: string; at: string }[] {
  return stylesheets(ROOT).flatMap((path) => {
    return rulesOf(readFileSync(path, "utf8")).flatMap((rule) => {
      const value = /(?:^|;)\s*text-decoration(?:-line)?\s*:\s*([^;]+)/u.exec(
        rule.body,
      )?.[1];
      if (value === undefined) return [];
      return selectorsOf(rule.selector).map((selector) => ({
        selector,
        value: value.trim(),
        at: path.slice(ROOT.length),
      }));
    });
  });
}

/** What a fact in an item link is drawn with (`ItemRow.tsx`). */
const FACTS = [
  "mac-item-link-glyph",
  "orchestrator-item-assignees",
  "orchestrator-item-base",
  "mac-badge",
];

describe("a link's underline", () => {
  const rules = decorations();
  /** The last compound of a selector: what the rule styles. */
  const subject = (selector: string) => selector.split(/[\s>+~]+/u).at(-1)!;

  it("is off on the item link itself, in every stylesheet and state", () => {
    const onLink = rules.filter((rule) =>
      /\.mac-item-link(?![\w-])/u.test(subject(rule.selector)),
    );
    expect(onLink.map((rule) => rule.value)).toEqual(["none"]);
    expect(onLink[0]!.selector).toBe(".mac-item-link.mac-item-link");
  });

  it("is on the label, and on no other part or fact of it", () => {
    const parts = rules.filter((rule) => {
      const last = subject(rule.selector);
      return (
        /\.mac-item-link-/u.test(last) ||
        FACTS.some((fact) => last.includes(`.${fact}`))
      );
    });
    expect(parts.map((rule) => `${rule.selector}: ${rule.value}`)).toEqual([
      ".mac-item-link-label: underline",
    ]);
  });
});
