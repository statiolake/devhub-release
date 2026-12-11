/*
 * Which pages may have a window background.
 *
 * `styles/windowBackground.css` is the only place that paints a page's body.
 * The window's one document and Settings are each a window, and paint one
 * when there is no material to reveal. What is drawn over the ground — the
 * browser's pages, every region, a sheet, a notice, the tooltip — is drawn
 * above the body in the same document, so the one rule paints the body and
 * nothing else: a rule that reached an element drawn over a page would paint
 * the canvas over it.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const STYLESHEET = "windowBackground.css";

/** Every stylesheet an entry pulls in, followed one level deep. */
const stylesheetsOf = (entry: string): readonly string[] =>
  [...read(entry).matchAll(/^import "([^"]+\.css)";$/gm)].map(([, path]) =>
    path.replace(/^.*\//, ""),
  );

const WINDOW_PAGES = [
  ["the window's document", "../main.tsx"],
  ["Settings", "../../settings/SettingsApp.tsx"],
] as const;

describe("the window background", () => {
  it("is declared in one file and nowhere else", () => {
    // Not in the tokens every page imports: that is how it reached the
    // layers, and how the picker stopped being transparent.
    expect(read("tokens.css")).not.toMatch(/^\s*body \{[^}]*background: var/ms);
    expect(read(STYLESHEET)).toContain(
      ':root[data-window-material="none"] body {',
    );
    expect(read(STYLESHEET)).toContain(
      "(prefers-reduced-transparency: reduce)",
    );
    // And no shared sheet smuggles it back in behind an entry's back: an
    // entry's import list is the whole of what a page's body obeys.
    for (const shared of ["tokens.css", "shell.css", "macos.css"]) {
      expect(read(shared)).not.toContain(`@import`);
    }
  });

  it.each(WINDOW_PAGES)("is imported by %s", (_name, entry) => {
    expect(stylesheetsOf(entry)).toContain(STYLESHEET);
  });

  /** Every rule in it is the body's: nothing drawn over it is painted by it. */
  it("paints the body and nothing drawn over it", () => {
    const selectors = [...read(STYLESHEET).matchAll(/^\s*([^@/*\s][^{]*)\{/gm)]
      .map(([, selector]) => selector!.trim())
      .filter((selector) => selector !== "");
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector).toMatch(/(^|\s)body$/u);
  });
});
