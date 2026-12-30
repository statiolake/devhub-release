/* `docs/design-language.md`, "The pointer". */

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readSheet, rulesOf, stylesheets } from "../../../test/sheet";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

const read = (path: string): string => readSheet(join(SRC, path));

function cursorOf(body: string): string | undefined {
  return /(?:^|;|\s)cursor:\s*([\w-]+)/.exec(body)?.[1];
}

const TOKENS = "shell/styles/tokens.css";

/** As the arrow rule names them. */
const CONTROLS = [
  "button",
  "summary",
  "select",
  'label:has(> input:is([type="checkbox"], [type="radio"]))',
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
];

describe("the pointer", () => {
  it("is the hand over a link only, in one rule of tokens.css, and not over one that is disabled", () => {
    const css = rulesOf(read(TOKENS));
    const hands = css.filter((rule) => cursorOf(rule.body) === "pointer");
    expect(hands.map((rule) => rule.selector)).toEqual([
      ':where(a[href], [role="link"]):not(:disabled, [aria-disabled="true"])',
    ]);
    const disabled = css.filter(
      (rule) => rule.selector === ':is(:disabled, [aria-disabled="true"])',
    );
    expect(disabled.map((rule) => cursorOf(rule.body))).toEqual(["default"]);
  });

  it("is the arrow over every control, even inside selectable text, in one rule of tokens.css", () => {
    const arrows = rulesOf(read(TOKENS)).filter(
      (rule) =>
        cursorOf(rule.body) === "default" &&
        rule.selector.startsWith(":where("),
    );
    expect(arrows).toHaveLength(1);
    const { selector } = arrows[0]!;
    for (const control of CONTROLS) expect(selector).toContain(control);
    expect(selector).not.toContain("a[href]");
    expect(selector).not.toContain('[role="link"]');
    expect(selector).toMatch(/\)$/);
  });

  it("is set by no component: every hand or arrow is one of tokens.css's", () => {
    const others: string[] = [];
    for (const path of stylesheets(SRC)) {
      if (path === join(SRC, TOKENS)) continue;
      for (const rule of rulesOf(readFileSync(path, "utf8"))) {
        const cursor = cursorOf(rule.body);
        if (cursor === "pointer" || cursor === "default")
          others.push(`${relative(SRC, path)}: ${rule.selector}`);
      }
    }
    expect(others).toEqual([]);
  });

  it("is the I-beam over selectable text by inheritance, so a link inside it keeps the hand for what it holds", () => {
    const css = read(TOKENS);
    const auto = rulesOf(css).filter((rule) => cursorOf(rule.body) === "auto");
    expect(auto).toHaveLength(1);
    const roots = auto[0]!.selector.split(", ");
    expect(roots).toContain(".conversation-selectable");
    expect(roots).not.toContain(".conversation-selectable *");
    expect(
      rulesOf(css).find((rule) => rule.selector === "*, *::before, *::after")
        ?.body,
    ).toMatch(/cursor:\s*inherit;/);
    expect(
      rulesOf(css)
        .filter((rule) => rule.selector === ":root")
        .map((rule) => cursorOf(rule.body))
        .filter((cursor) => cursor !== undefined),
    ).toEqual(["default"]);
  });
});

describe("the pointer on the Editor page", () => {
  const MONACO = join(SRC, "../node_modules/monaco-editor/esm");
  const EDITOR_CSS = "editor/page/editor.css";

  function monacoHands(): string[] {
    const hands = new Set<string>();
    for (const path of stylesheets(MONACO)) {
      for (const rule of rulesOf(readFileSync(path, "utf8"))) {
        if (cursorOf(rule.body) !== "pointer") continue;
        for (const one of rule.selector.split(",")) {
          const selector = one.trim();
          // CSS nesting (only the multi-diff editor's, which the page does
          // not load) reads as a declaration and a `&` here.
          if (selector.includes(";") || selector.startsWith("&")) continue;
          hands.add(selector);
        }
      }
    }
    return [...hands];
  }

  it("is the arrow over every control Monaco draws: each of its hands is reset", () => {
    const css = rulesOf(read(EDITOR_CSS));
    const resets = css.filter((rule) => cursorOf(rule.body) === "inherit");
    const hands = monacoHands();
    expect(hands.length).toBeGreaterThan(20);
    for (const hand of hands) {
      const reset = resets.some(
        (rule) =>
          rule.selector.startsWith(".devhub-editor-page") &&
          rule.selector.includes(hand),
      );
      expect(reset, hand).toBe(true);
    }
  });

  it("wears tokens.css, and sets no hand or arrow of its own", () => {
    expect(read("shell/start.ts")).toContain('import "./styles/tokens.css";');
    const own = rulesOf(read(EDITOR_CSS)).filter((rule) => {
      const cursor = cursorOf(rule.body);
      return cursor === "pointer" || cursor === "default";
    });
    expect(own).toEqual([]);
  });
});
