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
 * - every rule that sets a monospace face (`--font-mono`, the Neovim grid's
 *   `--nvim-grid-font`), and the browser's `code, kbd, pre, samp`: code
 *   blocks, inline code, diffs, command output, the permission prompt's
 *   command, Neovim's DOM text on its grid;
 * - the fields a person types into (`input`, `textarea`, a contenteditable
 *   composer): the caret and an IME's composition stay on the characters;
 * - paths and URLs drawn as text or links.
 *
 * Whether the spacing is actually drawn is `autospace.test.ts`'s, in
 * DevHub's Electron.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

const read = (relative: string): string =>
  readFileSync(join(SRC, relative), "utf8");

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
const INHERITED =
  /text-autospace:\s*inherit;[\s\S]*text-spacing-trim:\s*inherit;/;

// A monospace face — perhaps behind the Neovim page's icon font (its
// `unicode-range` is the Nerd Font icons only) — in `font-family` or `font`.
const MONO_FACE =
  /(?:font-family:\s*(?:"DevHub Nerd Symbols",\s*)?|(?<![-\w])font:[^;]*)var\(--(?:font-mono|nvim-grid-font)\)/;

// A rule whose subject is `code`, `kbd`, `pre` or `samp`: the browser's own
// rule for them (`tokens.css`) already turns it off, whatever face this one
// sets.
const CODE_ELEMENT = /(?:^|[\s>+~])(?:code|kbd|pre|samp)(?:[:[.][^,]*)?$/;

const FIELDS =
  'input, textarea, [contenteditable]:not([contenteditable="false"])';

const ROOTS = [
  { file: "shell/styles/tokens.css", selector: ":root" },
  { file: "settings/settings.css", selector: "body" },
  { file: "taskManager/taskManager.css", selector: "body" },
] as const;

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
    for (const file of ["settings/settings.css", "taskManager/taskManager.css"])
      expect(ruleFor(read(file), "button, select")).toMatch(INHERITED);
  });

  it("is turned off in every field a person types into", () => {
    for (const { file } of ROOTS)
      expect(ruleFor(read(file), FIELDS), file).toMatch(OFF);
    // The composer's tint, drawn behind its field in the field's metrics.
    expect(
      ruleFor(
        read("shell/conversation/conversation.css"),
        ".conversation-composer-backdrop",
      ),
    ).toMatch(OFF);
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
    expect(
      ruleFor(read("shell/styles/tokens.css"), "code, kbd, pre, samp"),
    ).toMatch(OFF);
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

  it("is turned on nowhere but the roots", () => {
    for (const path of stylesheets(SRC)) {
      for (const rule of rules(readFileSync(path, "utf8"))) {
        if (
          !/text-autospace:\s*normal|text-spacing-trim:\s*trim-start/.test(
            rule.body,
          )
        )
          continue;
        expect(
          ROOTS.some(
            ({ file, selector }) =>
              path.endsWith(join(...file.split("/"))) &&
              rule.selector === selector,
          ),
          `${path}: ${rule.selector}`,
        ).toBe(true);
      }
    }
  });
});
