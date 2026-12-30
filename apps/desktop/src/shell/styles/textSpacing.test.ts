/*
 * DevHub sets Japanese the usual way, everywhere (`docs/design-language.md`,
 * "Type and icons"), and keeps the characters where they are wherever a space
 * would move a column, a caret or a path. Inside code only a rule that sets the
 * UI face back turns it on again.
 *
 * Whether the spacing is drawn is `autospace.test.ts`'s.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readSheet, rulesOf, stylesheets } from "../../../test/sheet";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

const read = (relative: string): string => readSheet(join(SRC, relative));

function ruleFor(css: string, selector: string): string {
  const found = rulesOf(css).filter((rule) => rule.selector === selector);
  expect(found, selector).toHaveLength(1);
  return found[0].body;
}

const TYPESETTING =
  /text-autospace:\s*normal;[\s\S]*text-spacing-trim:\s*trim-start;/;
const OFF =
  /text-autospace:\s*no-autospace;[\s\S]*text-spacing-trim:\s*space-all;/;
const UI_FACE = /font-family:\s*var\(--font-ui\)/;
const INHERITED =
  /text-autospace:\s*inherit;[\s\S]*text-spacing-trim:\s*inherit;/;

// Perhaps behind the grid's icon font, whose `unicode-range` is the Nerd Font
// icons only.
const MONO_FACE =
  /(?:font-family:\s*(?:"DevHub Nerd Symbols",\s*)?|(?<![-\w])font:[^;]*)var\(--font-mono\)/;

// The browser's own rule for these (`tokens.css`) already turns it off,
// whatever face a rule sets them in.
const CODE_ELEMENT = /(?:^|[\s>+~])(?:code|kbd|pre|samp)(?:[:[.][^,]*)?$/;

// Every window's entry loads it (`lineHeight.test.ts` holds them to it), so no
// window restates it.
const ROOTS = [{ file: "shell/styles/tokens.css", selector: ":root" }] as const;

describe("text spacing", () => {
  it("is turned on at the root of every window", () => {
    for (const { file, selector } of ROOTS) {
      const css = read(file);
      const roots = rulesOf(css).filter((rule) => rule.selector === selector);
      expect(
        roots.some((rule) => TYPESETTING.test(rule.body)),
        `${file}: ${selector}`,
      ).toBe(true);
    }
  });

  it("is inherited by a button, which the browser would not do", () => {
    const tokens = read("shell/styles/tokens.css");
    const controls = ruleFor(tokens, "button, input, textarea, select");
    expect(controls).toMatch(/font:\s*inherit;/);
    expect(controls).toMatch(INHERITED);
  });

  it("is left on in the fields a person types into", () => {
    for (const { file } of ROOTS)
      expect(
        rulesOf(read(file)).filter(
          (rule) =>
            /\b(input|textarea)\b/.test(rule.selector) && OFF.test(rule.body),
        ),
        file,
      ).toEqual([]);
  });

  it("is turned off by every rule that sets a monospace face, and for code", () => {
    let monospaced = 0;
    for (const path of stylesheets(SRC)) {
      for (const rule of rulesOf(readFileSync(path, "utf8"))) {
        if (!MONO_FACE.test(rule.body)) continue;
        monospaced += 1;
        if (rule.selector.split(",").every((one) => CODE_ELEMENT.test(one)))
          continue;
        expect(rule.body, `${path}: ${rule.selector}`).toMatch(OFF);
      }
    }
    expect(ruleFor(read("shell/styles/tokens.css"), "code, pre, samp")).toMatch(
      OFF,
    );
    expect(monospaced).toBeGreaterThan(0);
  });

  it("is turned off for paths and URLs", () => {
    expect(
      ruleFor(
        read("shell/conversation/conversation.css"),
        ".conversation-path-link, .conversation-path-missing, .conversation-request-url",
      ),
    ).toMatch(OFF);
    expect(
      ruleFor(
        read("shell/styles/macos.css"),
        ".mac-path, .mac-path-head, .cut-name",
      ),
    ).toMatch(OFF);
  });

  it("is turned on nowhere but the roots, and where the UI face is set back inside code", () => {
    for (const path of stylesheets(SRC)) {
      for (const rule of rulesOf(readFileSync(path, "utf8"))) {
        if (
          !/text-autospace:\s*normal|text-spacing-trim:\s*trim-start/.test(
            rule.body,
          )
        )
          continue;
        const root = ROOTS.some(
          ({ file, selector }) =>
            path.endsWith(join(...file.split("/"))) &&
            rule.selector === selector,
        );
        if (root) continue;
        expect(rule.body, `${path}: ${rule.selector}`).toMatch(UI_FACE);
        expect(rule.body, `${path}: ${rule.selector}`).toMatch(TYPESETTING);
      }
    }
  });
});
