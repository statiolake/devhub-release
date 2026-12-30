import { describe, expect, it } from "vitest";
import { readSheet, rulesOf } from "../../../test/sheet";

describe("the row's strength", () => {
  const css = readSheet(new URL("smartButtons.css", import.meta.url));
  // The fades of the keyframes are motion, not strength.
  const rules = rulesOf(
    css.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, ""),
  );

  it("has no opacity outside its enter and exit motion", () => {
    expect(
      rules.filter((rule) => /(?:^|;)\s*opacity:/u.test(rule.body)),
    ).toEqual([]);
  });

  it("is no box: the row has no ground, edge or blur of its own", () => {
    const row = rules.filter((rule) =>
      /^\.smart-buttons(?:\[[^\]]+\])*$/u.test(rule.selector),
    );
    expect(row.length).toBeGreaterThan(0);
    for (const rule of row) {
      expect(rule.body).not.toMatch(/background|box-shadow|backdrop-filter/u);
    }
    expect(css).not.toMatch(/backdrop-filter/u);
  });
});
