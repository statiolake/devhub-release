/*
 * DevHub sets Japanese the usual way, everywhere (the person: 「すべての css
 * で…日本語と英語の隙間を入れる設定入れて」), and keeps the characters where
 * they are wherever a space would move a column, a caret or a path.
 *
 * The root turns on `text-autospace` (the space between CJK and Latin letters
 * or digits) and `text-spacing-trim: trim-start` (full-width punctuation
 * trimmed where two meet and at a line's start): `tokens.css` on every page
 * that loads it, and the Settings and Task Manager windows' own roots. A
 * button inherits it (a control does not, unless told). It is turned off —
 * `no-autospace` and `space-all` — by:
 *
 * - every rule that sets a monospace face (`--font-mono`), and the
 *   browser's `code, kbd, pre, samp`: code blocks, inline code, diffs,
 *   command output, the permission prompt's command;
 * - paths and URLs drawn as text or links.
 *
 * Inside code it is turned on again, both as the root does, only by a rule
 * that sets the UI face (`--font-ui`) back: a title in a menu of code reads
 * as the UI's text does.
 *
 * Whether the spacing is actually drawn is `autospace.test.ts`'s, in
 * DevHub's Electron.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readSheet } from "../../../test/sheet";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

const read = (relative: string): string => readSheet(join(SRC, relative));

function stylesheets(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return stylesheets(path);
    return name.endsWith(".css") ? [path] : [];
  });
}

/** Every rule in a stylesheet, comments dropped: its selector and its body. */
function rules(css: string): readonly { selector: string; body: string }[] {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
    ([, selector, body]) => ({
      selector: selector.replace(/\s+/g, " ").trim(),
      body,
    }),
  );
}

function ruleFor(css: string, selector: string): string {
  const found = rules(css).filter((rule) => rule.selector === selector);
  expect(found, selector).toHaveLength(1);
  return found[0].body;
}

const TYPESETTING =
  /text-autospace:\s*normal;[\s\S]*text-spacing-trim:\s*trim-start;/;
const OFF =
  /text-autospace:\s*no-autospace;[\s\S]*text-spacing-trim:\s*space-all;/;
// The UI face, set back inside code.
const UI_FACE = /font-family:\s*var\(--font-ui\)/;
const INHERITED =
  /text-autospace:\s*inherit;[\s\S]*text-spacing-trim:\s*inherit;/;

// A monospace face — perhaps behind the grid's icon font (its
// `unicode-range` is the Nerd Font icons only) — in `font-family` or `font`.
const MONO_FACE =
  /(?:font-family:\s*(?:"DevHub Nerd Symbols",\s*)?|(?<![-\w])font:[^;]*)var\(--font-mono\)/;

// A rule whose subject is `code`, `kbd`, `pre` or `samp`: the browser's own
// rule for them (`tokens.css`) already turns it off, whatever face this one
// sets.
const CODE_ELEMENT = /(?:^|[\s>+~])(?:code|kbd|pre|samp)(?:[:[.][^,]*)?$/;

// The one root: every window's entry loads `tokens.css` (`lineHeight.test.ts`
// holds them to it), so no window restates it.
const ROOTS = [{ file: "shell/styles/tokens.css", selector: ":root" }] as const;

describe("text spacing", () => {
  it("is turned on at the root of every window", () => {
    for (const { file, selector } of ROOTS) {
      const css = read(file);
      const roots = rules(css).filter((rule) => rule.selector === selector);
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
        rules(read(file)).filter(
          (rule) =>
            /\b(input|textarea)\b/.test(rule.selector) && OFF.test(rule.body),
        ),
        file,
      ).toEqual([]);
  });

  it("is turned off by every rule that sets a monospace face, and for code", () => {
    let monospaced = 0;
    for (const path of stylesheets(SRC)) {
      for (const rule of rules(readFileSync(path, "utf8"))) {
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
    expect(monospaced).toBeGreaterThan(10);
  });

  it("is turned off for paths and URLs", () => {
    expect(
      ruleFor(
        read("shell/conversation/conversation.css"),
        ".conversation-path-link, .conversation-path-missing, .conversation-request-url",
      ),
    ).toMatch(OFF);
    expect(ruleFor(read("shell/styles/macos.css"), ".mac-path")).toMatch(OFF);
  });

  it("is turned on nowhere but the roots, and where the UI face is set back inside code", () => {
    for (const path of stylesheets(SRC)) {
      for (const rule of rules(readFileSync(path, "utf8"))) {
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
