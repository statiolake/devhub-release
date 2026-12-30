import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readSheet } from "../../../test/sheet";

const read = (relative: string): string =>
  readSheet(fileURLToPath(new URL(relative, import.meta.url)));

const STYLESHEET = "windowBackground.css";

const stylesheetsOf = (entry: string): readonly string[] =>
  [...read(entry).matchAll(/^import "([^"]+\.css)";$/gm)].map(([, path]) =>
    path.replace(/^.*\//, ""),
  );

const WINDOW_PAGES = [
  ["the window's document", "../start.ts"],
  ["Settings", "../../settings/SettingsApp.tsx"],
] as const;

describe("the window background", () => {
  it("is declared in one file and nowhere else", () => {
    // Not in the tokens every page imports, whose pages are not all windows.
    expect(read("tokens.css")).not.toMatch(/^\s*body \{[^}]*background: var/ms);
    expect(read(STYLESHEET)).toContain(
      ':root[data-window-material="none"] body {',
    );
    expect(read(STYLESHEET)).toContain(
      "(prefers-reduced-transparency: reduce)",
    );
    // An entry's import list is the whole of what a page's body obeys.
    for (const shared of ["tokens.css", "shell.css", "macos.css"]) {
      expect(read(shared)).not.toContain(`@import`);
    }
  });

  it.each(WINDOW_PAGES)("is imported by %s", (_name, entry) => {
    expect(stylesheetsOf(entry)).toContain(STYLESHEET);
  });

  it("paints the body and nothing drawn over it", () => {
    const selectors = [...read(STYLESHEET).matchAll(/^\s*([^@/*\s][^{]*)\{/gm)]
      .map(([, selector]) => selector!.trim())
      .filter((selector) => selector !== "");
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector).toMatch(/(^|\s)body$/u);
  });
});
