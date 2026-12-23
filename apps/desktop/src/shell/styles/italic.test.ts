/**
 * Nothing DevHub writes is italic (`docs/design-language.md`, "Type and
 * icons"): Japanese has no italic, and what is not final is in the quieter
 * ink.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..");

describe("a sheet", () => {
  it("slants no text", () => {
    const found = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((one) => /\.css$/u.test(one))
      .filter((file) =>
        /font-style\s*:\s*(?:italic|oblique)/u.test(
          readFileSync(join(SRC, file), "utf8").replace(
            /\/\*[\s\S]*?\*\//gu,
            "",
          ),
        ),
      );
    expect(found).toEqual([]);
  });
});
