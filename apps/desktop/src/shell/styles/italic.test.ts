/**
 * Nothing DevHub writes is italic (`docs/design-language.md`, "Type and
 * icons").
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { uncommented } from "../../../test/sheet";

const SRC = join(__dirname, "..", "..");

describe("a sheet", () => {
  it("slants no text", () => {
    const found = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((one) => /\.css$/u.test(one))
      .filter((file) =>
        /font-style\s*:\s*(?:italic|oblique)/u.test(
          uncommented(readFileSync(join(SRC, file), "utf8")),
        ),
      );
    expect(found).toEqual([]);
  });
});
