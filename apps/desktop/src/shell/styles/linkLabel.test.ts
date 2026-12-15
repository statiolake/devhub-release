/*
 * A link's underline marks its label alone (`docs/design-language.md`, "An
 * item link"; the person: 「タイトルのしたにだけ下線あればいい」): the item
 * link is not underlined as a whole, in any state, and of its parts only
 * the label is — never its glyph, its number beside a title, or the facts
 * after it (a lane's badge, assignees, where a pull request is to merge).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

function stylesheets(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((each) => {
    const path = join(directory, each.name);
    if (each.isDirectory()) return stylesheets(path);
    return each.name.endsWith(".css") ? [path] : [];
  });
}

/** Every rule that sets `text-decoration`: its selectors and the value. */
function decorations(): { selector: string; value: string; at: string }[] {
  return stylesheets(ROOT).flatMap((path) => {
    const css = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].flatMap(
      ([, selectors, body]) => {
        const value = /(?:^|;)\s*text-decoration(?:-line)?\s*:\s*([^;]+)/u.exec(
          body!,
        )?.[1];
        if (value === undefined) return [];
        return selectors!.split(",").map((selector) => ({
          selector: selector.trim().replace(/\s+/gu, " "),
          value: value.trim(),
          at: path.slice(ROOT.length),
        }));
      },
    );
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
    // Held over a text link's rule for every `a` in a transcript.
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
