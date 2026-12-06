/**
 * A specification says what is (`docs/decisions/` says why, and what it
 * replaced; the work ledger says what is left). These two specs once grew
 * a migration appendix, "As built (XTn)" sections in the order they were
 * built and decisions read through later ones; this fails on those marks
 * coming back, and on a link inside a spec to a section it does not have.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const DOCS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "docs",
);
const SPECS = ["orchestrator.md", "editor-extensions.md"] as const;

/** What a decision record or the work ledger says, never the spec. */
const MARKS: readonly RegExp[] = [
  /As built/u,
  /\b[Dd]ecisions? \d/u,
  /\b[Pp]hase \d/u,
  /\bSuperseded\b|\bsupersedes? (?:decision|editor\.md)|This supersedes/u,
  /Migration from the current code/u,
];

/** GitHub's anchor for a heading. */
function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/gu, "-");
}

/** The headings of `text`, outside code fences. */
function headings(text: string): readonly string[] {
  let fence = false;
  return text.split("\n").flatMap((line) => {
    if (line.startsWith("```")) fence = !fence;
    const match = fence ? null : /^#{1,6} (.*)$/u.exec(line);
    return match === null ? [] : [match[1]!];
  });
}

describe.each(SPECS)("docs/%s", (name) => {
  const text = readFileSync(join(DOCS, name), "utf8");

  it("has no migration notes, as-built notes, phases or numbered decisions", () => {
    const found = text
      .split("\n")
      .flatMap((line, index) =>
        MARKS.filter((mark) => mark.test(line)).map(
          () => `${String(index + 1)}: ${line.trim().slice(0, 80)}`,
        ),
      );
    expect(found).toEqual([]);
  });

  it("links only to sections it has", () => {
    const anchors = new Set(headings(text).map(slug));
    const broken = [...text.matchAll(/\]\(#([^)]+)\)/gu)]
      .map((match) => match[1]!)
      .filter((anchor) => !anchors.has(anchor));
    expect(broken).toEqual([]);
  });
});
