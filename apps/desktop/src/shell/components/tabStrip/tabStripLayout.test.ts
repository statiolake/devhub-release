/*
 * The strip's new-tab button stands on the tabs' centre line (#228): laid
 * out by DevHub's own Electron from the real stylesheets, and read off the
 * boxes. The strip used to put its children at its top, so the button (24)
 * stood 2px above the centre of the tabs (28).
 */

import { describe, expect, it } from "vitest";
import { layOut, layoutCommand } from "../../styles/layoutPage";

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/macos.css",
  "shell/components/tabStrip/tabStrip.css",
];

const tab = (label: string, current: boolean) =>
  `<div class="mac-hit devhub-tab" role="tab" aria-selected="${String(current)}"><span class="devhub-tab-label">${label}</span></div>`;

const strip = (scheme: string) =>
  `<div data-measure data-shot="${scheme}" class="devhub-tabs" role="tablist" style="color-scheme:${scheme}">${tab("zsh", true)}${tab("design-language.md", false)}<button type="button" class="mac-icon-button devhub-tabs-new"><svg viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg></button><button type="button" class="mac-hit devhub-tabs-more">+3</button></div>`;

describe.skipIf(layoutCommand === undefined)("the tab strip, laid out", () => {
  it("centres the new-tab button and the count on the tabs' line, in the row above the gap to the panes", async () => {
    const { samples, log } = await layOut(
      "tab-strip",
      SHEETS,
      [
        {
          name: "strip",
          variants: { light: strip("light"), dark: strip("dark") },
        },
      ],
      "2",
      process.env["TAB_STRIP_SHOTS"],
    );
    expect(samples, log).toBeDefined();
    for (const measured of Object.values(samples![0]!.variants)) {
      const [first, second, add, more] = measured.parts;
      const centre = (part: { top: number; height: number }) =>
        part.top + part.height / 2;
      // `--strip-height`: a row (`--row-height`) and the inset under it.
      expect(measured.height).toBe(36);
      expect(first!.height).toBe(28);
      expect(first!.top).toBe(second!.top);
      // The icon button, `--control-height` square.
      expect([add!.width, add!.height]).toEqual([24, 24]);
      expect(centre(add!)).toBe(centre(first!));
      expect(centre(more!)).toBe(centre(first!));
    }
  }, 150_000);

  // Selection never changes what an item measures (#251): the current tab
  // used to be medium, so a tab grew when it was switched to and an
  // ellipsised title lost a letter.
  it("a tab is as wide, and its title cut at the same place, current or not and unread or not", async () => {
    const LONG = "docs/design-language-and-its-implementation-plan.md";
    type State = "rest" | "current" | "unread";
    const one = (shot: string, label: string, is: State, on: "tab" | "label") =>
      `<div class="devhub-tabs" role="tablist" data-shot="${shot}-${is}"><div ${on === "tab" ? "data-measure" : ""} class="mac-hit devhub-tab" role="tab" aria-selected="${String(is === "current")}"><span ${on === "label" ? "data-measure" : ""} class="devhub-tab-label">${label}</span>${is === "unread" ? '<span class="devhub-tab-unread"></span>' : ""}</div></div>`;
    const sample = (name: string, label: string, on: "tab" | "label") => ({
      name,
      variants: Object.fromEntries(
        (["rest", "current", "unread"] as const).map((is) => [
          is,
          one(name, label, is, on),
        ]),
      ),
    });
    const { samples, log } = await layOut(
      "tab-weight",
      SHEETS,
      [
        sample("fits", "design-language.md", "tab"),
        sample("cut", LONG, "tab"),
        sample("cut-title", LONG, "label"),
      ],
      "2",
      process.env["TAB_WEIGHT_SHOTS"],
    );
    expect(samples, log).toBeDefined();
    const of = (name: string) =>
      samples!.find((one) => one.name === name)!.variants;
    // The tab's own box: the mark of an unread one takes its place beside
    // the title, so only the current one is compared.
    for (const name of ["fits", "cut"])
      expect(of(name)["current"]!.width, name).toBe(of(name)["rest"]!.width);
    expect(of("fits")["rest"]!.width).toBeLessThan(220);
    expect(of("cut")["rest"]!.width).toBe(220);
    // A title that is cut: its text is as wide whatever the tab's state, so
    // it is cut at the same letter.
    const title = of("cut-title");
    expect(title["rest"]!.scrollWidth).toBeGreaterThan(title["rest"]!.width);
    for (const is of ["current", "unread"])
      expect(title[is]!.scrollWidth, is).toBe(title["rest"]!.scrollWidth);
  }, 150_000);
});
