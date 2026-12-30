/* The keyboard's focus mark (`docs/design-language.md`, "States, once"). */

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stylesheets, uncommented } from "../../../test/sheet";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

function offsets(css: string): readonly string[] {
  const bare = uncommented(css);
  return [...bare.matchAll(/outline-offset:\s*([^;}]+)/g)].map(([, value]) =>
    value!.trim(),
  );
}

/** An outline that is no ring of a control's: a drawn part nothing focuses. */
const DRAWN = [
  // The browser chrome's ground, outside the line round the page.
  ".browser-page-slot::before",
];

function withoutDrawn(css: string): string {
  return uncommented(css).replace(
    /([^{}]+)\{[^{}]*\}/g,
    (rule, selector: string) => (DRAWN.includes(selector.trim()) ? "" : rule),
  );
}

describe("the focus ring", () => {
  it("is drawn by tokens.css on the control's own edge, 2px inward", () => {
    const css = readFileSync(join(SRC, "shell/styles/tokens.css"), "utf8");
    const rule = /(?:^|\})\s*:focus-visible\s*\{([^}]*)\}/.exec(
      uncommented(css),
    )?.[1];
    expect(rule).toMatch(/outline:\s*var\(--focus-mark\)/);
    expect(offsets(rule ?? "")).toEqual(["var(--focus-mark-offset)"]);
    expect(css).toMatch(/--focus-mark:\s*2px solid var\(--focus-ring\);/);
    expect(css).toMatch(/--focus-mark-offset:\s*-2px;/);
  });

  it("never stands off a control, on any page", () => {
    const gapped = stylesheets(SRC).flatMap((path) =>
      offsets(withoutDrawn(readFileSync(path, "utf8")))
        .filter(
          (value) =>
            !/^(0|-\d+(\.\d+)?px|var\(--focus-mark-offset\))$/.test(value),
        )
        .map((value) => `${relative(SRC, path)}: ${value}`),
    );
    expect(gapped).toEqual([]);
  });
});
