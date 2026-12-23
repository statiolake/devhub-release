/*
 * A select's chevron is a picture in its ground (`.mac-popup`, `macos.css`):
 * a rule that sets the ground by the shorthand puts back how the picture is
 * laid (tiled, from the corner), and the chevron covers the words.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..");

const sheets = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(
  (file) => file.endsWith(".css"),
);

describe("a select's ground", () => {
  it("is set by its colour alone, never by the shorthand", () => {
    const wrong = sheets.flatMap((file) =>
      readFileSync(join(SRC, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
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
