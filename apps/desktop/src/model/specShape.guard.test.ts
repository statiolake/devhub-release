/**
 * A specification says what is (`docs/decisions/` says why, and what it
 * replaced; the work ledger says what is left). These specs once grew
 * a migration appendix, "As built" sections in the order they were
 * built and decisions read through later ones; this fails on those marks
 * coming back.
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
const SPECS = [
  "orchestrator.md",
  "language-servers.md",
  "extensions.md",
  "copilot.md",
] as const;

/** What a decision record or the work ledger says, never the spec. */
const MARKS: readonly RegExp[] = [
  /As built/u,
  /\b[Dd]ecisions? \d/u,
  /\b[Pp]hase \d/u,
  /\bSuperseded\b|\bsupersedes? (?:decision|editor\.md)|This supersedes/u,
  /Migration from the current code/u,
];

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
});
