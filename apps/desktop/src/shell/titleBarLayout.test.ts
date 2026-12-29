/*
 * Where the title bar's name is (the design language, "Title bar"): centred
 * in the window whatever stands beside it, cut short when it does not fit and
 * never pushed. Laid out by DevHub's own Electron from the real stylesheets.
 */

import { needs } from "../model/needs.testKit";
import { describe, expect, it } from "vitest";
import { layOut, lacksLayout } from "./styles/layoutPage.testKit";

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/macos.css",
  "shell/styles/shell.css",
  "shell/components/shell/titleBar.css",
];

const GLYPH = `<svg viewBox="0 0 16 16"><path d="M3 6h8v4a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z" fill="none" stroke="currentColor"/></svg>`;

/** The bar as `TitleBar.tsx` draws it, `width` wide, Keep awake on; what is measured is `measured`. */
const bar = (
  name: string,
  width: number,
  head: string,
  measured: "bar" | "awake",
  unread?: string,
) =>
  `<div data-shot="${name}" style="width:${String(width)}px;background:var(--chrome);color-scheme:dark"><header ${measured === "bar" ? "data-measure" : ""} class="title-bar" style="--traffic-light-span:76px;--titlebar-bar:32px">
    <div class="title-bar-leading">${`<button class="mac-hit mac-icon-button title-bar-button">${GLYPH}</button>`.repeat(3)}</div>
    <div class="title-bar-name"><span class="title-bar-name-head">${head}</span><span class="title-bar-name-tail"> — payments — DevHub</span></div>
    <div class="title-bar-trailing"><button class="mac-hit mac-icon-button title-bar-button title-bar-notifications" ${unread === undefined ? "" : "data-unread data-on"}>${GLYPH}${unread === undefined ? "" : `<span class="title-bar-notifications-count">${unread}</span>`}</button><button ${measured === "awake" ? "data-measure" : ""} class="mac-hit mac-icon-button title-bar-button title-bar-keep-awake" aria-pressed="true">${GLYPH}<span class="title-bar-keep-awake-label"><span data-off="">Awake off</span><span>Awake on</span></span></button></div>
  </header></div>`;

const SHORT = "index.ts";
const LONG = "Running: pnpm exec vitest run --reporter=verbose";

describe("the title bar", needs(lacksLayout), () => {
  it("has its name in the middle of the window, long or short, with the bell's count or without", async () => {
    const { samples, log } = await layOut(
      "title-bar-room",
      SHEETS,
      [
        {
          name: "bar",
          variants: {
            short: bar("short", 900, SHORT, "bar"),
            counted: bar("counted", 900, SHORT, "bar", "12"),
            long: bar("long", 560, LONG, "bar"),
            longCounted: bar("long-counted", 560, LONG, "bar", "12"),
          },
        },
        {
          name: "awake",
          variants: {
            wide: bar("wide", 900, SHORT, "awake"),
            narrow: bar("narrow", 560, LONG, "awake"),
          },
        },
      ],
      "2",
      process.env["TITLE_BAR_SHOTS"],
    );
    expect(samples, log).toBeDefined();
    const bars = samples![0]!.variants;
    for (const [name, one] of Object.entries(bars)) {
      const [leading, , trailing] = one!.parts;
      expect(trailing!.width, name).toBeCloseTo(leading!.width, 1);
    }
    // The count changes neither where the name is nor how much of it shows.
    expect(bars["counted"]!.parts[1]!.width).toBe(
      bars["short"]!.parts[1]!.width,
    );
    expect(bars["longCounted"]!.parts[1]!.width).toBe(
      bars["long"]!.parts[1]!.width,
    );
    // The trailing end has its own room: a long name takes no word from it.
    const { wide, narrow } = samples![1]!.variants;
    expect(narrow!.width).toBe(wide!.width);
    expect(narrow!.height).toBe(24);
  }, 150_000);
});
