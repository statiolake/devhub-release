/**
 * `[appearance] terminal_font_thicken` on the UI face's text of the Neovim's
 * native parts (`neovim.css`, "Thicken"): with it on, the surface is
 * `.neovim-thicken` and everything under it takes CoreText's smoothing
 * (`-webkit-font-smoothing: auto`), with no stroke; with it off, the page's
 * `antialiased` as before. Only the Neovim surface: the rest of the app keeps
 * the page's.
 */

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Vitest runs from the package root, and the stylesheets are files, not
// modules a test can import.
const DIR = "src/shell/neovim";
const neovimCss = readFileSync(`${DIR}/neovim.css`, "utf8");
const neovimApp = readFileSync(`${DIR}/NeovimApp.tsx`, "utf8");
const sheets = readdirSync(DIR)
  .filter((name) => name.endsWith(".css"))
  .map((name) => ({ name, css: readFileSync(`${DIR}/${name}`, "utf8") }));

/** Each rule of a sheet (no nesting), its selector list flattened to one line. */
function rules(css: string): { selectors: string[]; body: string }[] {
  const out: { selectors: string[]; body: string }[] = [];
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = re.exec(bare); m; m = re.exec(bare)) {
    const selector = (m[1] ?? "").replace(/\s+/g, " ").trim();
    if (selector.startsWith("@")) continue;
    out.push({
      selectors: splitSelectors(selector),
      body: (m[2] ?? "").replace(/\s+/g, " ").trim(),
    });
  }
  return out;
}

/** A selector list split on its top-level commas (`:is(a, b)` kept whole). */
function splitSelectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of list) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else current += ch;
  }
  parts.push(current.trim());
  return parts;
}

function declaration(body: string, property: string): string | undefined {
  return new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`)
    .exec(body)?.[1]
    ?.trim();
}

const thickenRules = sheets.flatMap(({ name, css }) =>
  rules(css)
    .filter((rule) => rule.selectors.some((s) => s.includes("neovim-thicken")))
    .map((rule) => ({ name, ...rule })),
);

describe("the Neovim's UI face, thickened", () => {
  it("is the surface's class only when the appearance says", () => {
    expect(neovimApp).toContain(
      'thicken === true ? "neovim-surface neovim-thicken" : "neovim-surface"',
    );
  });

  it("smooths the whole surface as CoreText does, with no stroke", () => {
    const surface = thickenRules.find((rule) =>
      rule.selectors.includes(".neovim-surface.neovim-thicken"),
    );
    expect(surface?.name).toBe("neovim.css");
    expect(declaration(surface?.body ?? "", "-webkit-font-smoothing")).toBe(
      "auto",
    );
    for (const rule of thickenRules) {
      expect(rule.body).not.toMatch(/text-stroke|font-weight/);
    }
  });

  it("lets go of the command line's count, the one UI text set antialiased", () => {
    const count = thickenRules.find((rule) =>
      rule.selectors.includes(
        ".neovim-surface.neovim-thicken .nvim-cmdline-count",
      ),
    );
    expect(declaration(count?.body ?? "", "-webkit-font-smoothing")).toBe(
      "auto",
    );
    // Off, it keeps the page's, as before.
    const off = rules(neovimCss).find((rule) =>
      rule.selectors.includes(".neovim-surface .nvim-cmdline-count"),
    );
    expect(declaration(off?.body ?? "", "-webkit-font-smoothing")).toBe(
      "antialiased",
    );
    // Nothing else under the surface sets the page's smoothing again, so
    // every native part inherits the surface's.
    const antialiased = sheets.flatMap(({ css }) =>
      rules(css)
        .filter((rule) =>
          /-webkit-font-smoothing:\s*antialiased/.test(rule.body),
        )
        .flatMap((rule) => rule.selectors),
    );
    expect(antialiased).toEqual([".neovim-surface .nvim-cmdline-count"]);
  });

  it("is the Neovim surface's alone", () => {
    for (const rule of thickenRules) {
      for (const selector of rule.selectors) {
        expect(selector.startsWith(".neovim-surface.neovim-thicken")).toBe(
          true,
        );
      }
    }
  });

  it("leaves the grid-face text's own stroke as it was", () => {
    const grid = rules(neovimCss).find((rule) =>
      rule.selectors.some((s) => s.includes(".completion-menu-word")),
    );
    expect(declaration(grid?.body ?? "", "-webkit-text-stroke-width")).toBe(
      "var(--nvim-grid-thicken, 0px)",
    );
  });
});
