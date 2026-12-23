/**
 * A press changes the ground and nothing else (`docs/design-language.md`,
 * "States, once"): no rule under `:active` scales, turns or moves what is
 * pressed, so a control is where and as large as it was while it is held.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..");

/** The rules under `:active` that move what is pressed. */
function moved(css: string, file: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  const out: string[] = [];
  for (const [, selector, body] of text.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    if (!/:active\b/u.test(selector!)) continue;
    if (
      /(?:^|;)\s*(?:transform|scale|translate|rotate)\s*:(?!\s*none)/u.test(
        body!,
      )
    )
      out.push(`${file}: ${selector!.replace(/\s+/gu, " ").trim()}`);
  }
  return out;
}

/** The rules under `:active` that give a ground and leave it to ease in. */
function eased(css: string, file: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  const out: string[] = [];
  for (const [, selector, body] of text.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    if (!/:active\b/u.test(selector!)) continue;
    if (
      /(?:^|;)\s*background(?:-color)?\s*:/u.test(body!) &&
      !/(?:^|;)\s*transition-duration\s*:\s*0s\s*(?:;|$)/u.test(body!)
    )
      out.push(`${file}: ${selector!.replace(/\s+/gu, " ").trim()}`);
  }
  return out;
}

describe("a press", () => {
  it("moves nothing, in any sheet", () => {
    const found = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((one) => /\.css$/u.test(one))
      .flatMap((file) => moved(readFileSync(join(SRC, file), "utf8"), file));
    expect(found).toEqual([]);
  });

  it("shows its ground in the frame of the press: the way down is not eased", () => {
    const found = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((one) => /\.css$/u.test(one))
      .flatMap((file) => eased(readFileSync(join(SRC, file), "utf8"), file));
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
      .exec(rule.replace(/\/\*[\s\S]*?\*\//gu, ""))?.[1]
      ?.split(",")
      .map((each) => each.trim().split(/\s+/u)[0]);
    expect(turning).toEqual(["background", "color"]);
  });
});
