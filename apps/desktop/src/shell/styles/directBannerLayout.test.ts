/*
 * The direct-mode band over a managed Agent's conversation
 * (`DirectTalkBanner`) is one line: it never grows in the pane's column, and
 * a narrow pane cuts its note rather than stacking the glyphs half the pane
 * tall.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  fileURLToPath(new URL("./shell.css", import.meta.url)),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ""
  );
}

describe("Direct-mode band layout", () => {
  it("is one line that never grows in the pane's column", () => {
    const band = rule(".conversation-direct");
    expect(band).toMatch(/flex:\s*none/);
    expect(band).toMatch(/white-space:\s*nowrap/);
    expect(band).not.toMatch(/flex-grow|grid-row/);
  });

  it("cuts the note with an ellipsis instead of stacking its glyphs", () => {
    const note = rule(".direct-note");
    expect(note).toMatch(/min-width:\s*0/);
    expect(note).toMatch(/overflow:\s*hidden/);
    expect(note).toMatch(/text-overflow:\s*ellipsis/);
  });
});
