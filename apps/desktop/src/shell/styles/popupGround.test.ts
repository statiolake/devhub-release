/* `fields.css` says what the shorthand does to a select's chevron. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { uncommented } from "../../../test/sheet";

const SRC = join(__dirname, "..", "..");

const sheets = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(
  (file) => file.endsWith(".css"),
);

describe("a select's ground", () => {
  it("is set by its colour alone, never by the shorthand", () => {
    const wrong = sheets.flatMap((file) =>
      uncommented(readFileSync(join(SRC, file), "utf8"))
        .split("}")
        .map((rule) => rule.split("{").slice(-2))
        .filter(
          ([selector = "", body = ""]) =>
            selector.includes(".mac-popup") &&
            /(^|[;\s])background:/.test(body),
        )
        .map(([selector = ""]) => `${file}: ${selector.trim()}`),
    );
    expect(wrong).toEqual([]);
  });
});
