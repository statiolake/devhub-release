import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * What a conversation does in a pane too narrow for a row, read from the
 * stylesheets, jsdom laying nothing out ("A narrow pane",
 * `docs/design-language.md`).
 */
const css = (name: string) =>
  readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
const rule = (sheet: string, selector: string) => {
  const at = sheet.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return sheet.slice(at, sheet.indexOf("}", at));
};

describe("a conversation in a narrow pane", () => {
  it("gives the composer's buttons a row of their own before it cuts a setting's value", () => {
    expect(rule(css("composer.css"), ".conversation-composer-toolbar")).toMatch(
      /flex-wrap: wrap/u,
    );
    // Its least is its longest value whole, so that is what must fit.
    expect(rule(css("settingPicker.css"), ".conversation-settings")).toMatch(
      /flex: 1 1 min-content/u,
    );
  });

  it("drops a fact of that line whole", () => {
    const facts = rule(css("transcript.css"), ".conversation-activity-facts");
    expect(facts).toMatch(/flex-wrap: wrap/u);
    expect(facts).toMatch(/height: var\(--leading\)/u);
    expect(facts).toMatch(/overflow: hidden/u);
  });
});
