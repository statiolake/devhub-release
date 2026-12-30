import { describe, expect, it } from "vitest";
import { bodyFor, readSheet } from "../../../test/sheet";

/*
 * What a conversation does in a pane too narrow for a row, read from the
 * stylesheets, jsdom laying nothing out ("A narrow pane",
 * `docs/design-language.md`).
 */
const css = (name: string) => readSheet(new URL(name, import.meta.url));

describe("a conversation in a narrow pane", () => {
  it("gives the composer's buttons a row of their own before it cuts a setting's value", () => {
    expect(
      bodyFor(css("composer.css"), ".conversation-composer-toolbar"),
    ).toMatch(/flex-wrap: wrap/u);
    // Its least is its longest value whole, so that is what must fit.
    expect(bodyFor(css("settingPicker.css"), ".conversation-settings")).toMatch(
      /flex: 1 1 min-content/u,
    );
  });

  it("drops a fact of that line whole", () => {
    const facts = bodyFor(
      css("transcript.css"),
      ".conversation-activity-facts",
    );
    expect(facts).toMatch(/flex-wrap: wrap/u);
    expect(facts).toMatch(/height: var\(--leading\)/u);
    expect(facts).toMatch(/overflow: hidden/u);
  });
});
