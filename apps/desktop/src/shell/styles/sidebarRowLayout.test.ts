/*
 * The Workspace row's line: the Issue is its icon alone, right after the name,
 * and a narrow row drops whole marks instead of clipping the folder.
 */

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readSheet } from "../../../test/sheet";

const css = readSheet(
  fileURLToPath(new URL("./shell.css", import.meta.url)),
).replace(/\/\*[\s\S]*?\*\//g, "");

describe("Workspace row layout", () => {
  it("does not pull the Issue title under the trailing marks", () => {
    expect(css).not.toMatch(/\.row-issue-title\.has-pr/);
    expect(css).not.toMatch(/margin-right:\s*-\d+px/);
  });

  it("keeps the Issue mark whole: an icon, never a fading title", () => {
    expect(css).toMatch(/\.row-issue-title\s*\{[^}]*flex:\s*none/);
    expect(css).not.toMatch(/\.row-issue-title\s*\{[^}]*mask-image/);
    expect(css).not.toMatch(/\.row-issue-note/);
  });

  it("lets the name's button, not the folder, give way", () => {
    expect(css).toMatch(
      /\.sidebar-context-button\.has-issue-title\s*\{[^}]*flex:\s*0 1 auto/,
    );
    expect(css).toMatch(/\.row-glyph\s*\{[^}]*flex:\s*0 0 var/);
  });

  it("shows context only while 6em of it fit, and is one line tall", () => {
    expect(css).toMatch(
      /\.row-text\s*\{[^}]*height:\s*1lh;[^}]*flex-wrap:\s*wrap;/,
    );
    expect(css).toMatch(
      /\.row-text > :is\(\.row-branch, \.row-name, \.row-note\):last-child\s*\{[^}]*flex:\s*1 0 6em/,
    );
  });

  it("hides the dash by what shows the row's buttons, and keeps its place", () => {
    for (const state of ["hover", "focus-within"]) {
      expect(css).toMatch(
        new RegExp(
          `\\.sidebar-row:${state} \\.row-action-button,[^{}]*\\{\\s*opacity: 1;`,
        ),
      );
      expect(css).toMatch(
        new RegExp(
          `\\.sidebar-row:${state} \\.row-terminal-activity > \\[data-status="unknown"\\][^{}]*\\{\\s*opacity: 0;`,
        ),
      );
    }
  });

  it("drops the Issue mark whole in a narrow row", () => {
    expect(css).toMatch(
      /\.workspace-row\s*\{[^}]*container-type:\s*inline-size/,
    );
    expect(css).toMatch(
      /@container workspace-row \(max-width: \d+px\)\s*\{[^}]*\.row-issue-title\s*\{[^}]*display:\s*none/,
    );
  });
});
