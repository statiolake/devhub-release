/**
 * A press changes the ground and nothing else (`docs/design-language.md`,
 * "States, once").
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { uncommented, rulesOf } from "../../../test/sheet";

const SRC = join(__dirname, "..", "..");

function moved(css: string, file: string): string[] {
  const out: string[] = [];
  for (const { selector, body } of rulesOf(css)) {
    if (!/:active\b/u.test(selector)) continue;
    if (
      /(?:^|;)\s*(?:transform|scale|translate|rotate)\s*:(?!\s*none)/u.test(
        body,
      )
    )
      out.push(`${file}: ${selector}`);
  }
  return out;
}

function eased(css: string, file: string): string[] {
  const out: string[] = [];
  for (const { selector, body } of rulesOf(css)) {
    if (!/:active\b/u.test(selector)) continue;
    if (
      /(?:^|;)\s*background(?:-color)?\s*:/u.test(body) &&
      !/(?:^|;)\s*transition-duration\s*:\s*0s\s*(?:;|$)/u.test(body)
    )
      out.push(`${file}: ${selector}`);
  }
  return out;
}

/** What `faults` finds in every sheet. */
const inSheets = (faults: (css: string, file: string) => string[]) =>
  readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((one) => /\.css$/u.test(one))
    .flatMap((file) => faults(readFileSync(join(SRC, file), "utf8"), file));

describe("a press", () => {
  it("moves nothing, in any sheet", () => {
    const found = inSheets(moved);
    expect(found).toEqual([]);
  });

  it("shows its ground in the frame of the press: the way down is not eased", () => {
    const found = inSheets(eased);
    expect(found).toEqual([]);
    expect(
      eased(
        ".a:active { background: red; } .b:active { background: red; transition-duration: 0s; } .c:active::after { opacity: 1; }",
        "x.css",
      ),
    ).toEqual(["x.css: .a:active"]);
  });

  it("is seen where a rule under `:active` scales or moves", () => {
    expect(
      moved(
        ".a:active svg { transform: scale(0.96); } .b:active { background: red; } .c:active { transform: none; } .d:hover { transform: translateY(-1px); } .e:active { color: red; scale: 0.9 }",
        "x.css",
      ),
    ).toEqual(["x.css: .a:active svg", "x.css: .e:active"]);
  });
});

describe("a button that changes kind or state", () => {
  it("turns its ink with its fill, so neither is seen on the other's", () => {
    const css = readFileSync(join(SRC, "shell/styles/buttons.css"), "utf8");
    const rule = /\n\.mac-button \{([^}]*)\}/u.exec(css)?.[1] ?? "";
    const turning = /transition\s*:([^;]*);/u
      .exec(uncommented(rule))?.[1]
      ?.split(",")
      .map((each) => each.trim().split(/\s+/u)[0]);
    expect(turning).toEqual(["background", "color"]);
  });
});
