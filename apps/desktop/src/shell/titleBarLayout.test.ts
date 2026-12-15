/*
 * What gives way when the title bar is short of room (the design language,
 * "Title bar"): a control's word first, then the name's head, a glyph never.
 * Laid out by DevHub's own Electron from the real stylesheets. Keep awake
 * used to keep its word at 560 wide while the name was cut.
 */

import { describe, expect, it } from "vitest";
import { layOut, layoutCommand } from "./styles/layoutPage";

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/macos.css",
  "shell/styles/shell.css",
];

const GLYPH = `<svg viewBox="0 0 16 16"><path d="M3 6h8v4a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z" fill="none" stroke="currentColor"/></svg>`;

/** The bar as `TitleBar.tsx` draws it, `width` wide, Keep awake on. */
const bar = (name: string, width: number, head: string) =>
  `<div data-shot="${name}" style="width:${String(width)}px;background:var(--chrome);color-scheme:dark"><header class="title-bar" style="--traffic-light-span:76px;--titlebar-bar:38px">
    <div class="title-bar-leading">${`<button class="mac-hit title-bar-button">${GLYPH}</button>`.repeat(3)}</div>
    <div class="title-bar-name"><span class="title-bar-name-head">${head}</span><span class="title-bar-name-tail"> — payments — DevHub</span></div>
    <div class="title-bar-trailing"><button class="mac-hit title-bar-button title-bar-notifications">${GLYPH}</button><button data-measure class="mac-hit title-bar-button title-bar-keep-awake" aria-pressed="true">${GLYPH}<span class="title-bar-keep-awake-label"><span data-off="">Awake off</span><span>Awake on</span></span></button></div>
  </header></div>`;

const HEAD = "Running: pnpm exec vitest run --reporter=verbose";

describe.skipIf(layoutCommand === undefined)(
  "the title bar, short of room",
  () => {
    it("Keep awake loses its word, whole, before the name is cut, and keeps its glyph", async () => {
      const { samples, log } = await layOut(
        "title-bar-room",
        SHEETS,
        [
          {
            name: "awake",
            variants: {
              wide: bar("wide", 900, HEAD),
              // Room for the name beside the glyph alone, not beside the word.
              between: bar("between", 620, HEAD),
              narrow: bar("narrow", 560, HEAD),
              tight: bar("tight", 420, HEAD),
            },
          },
        ],
        "2",
        process.env["TITLE_BAR_SHOTS"],
      );
      expect(samples, log).toBeDefined();
      const { wide, between, narrow, tight } = samples![0]!.variants;
      const [glyph, word] = wide!.parts;
      // With room: the glyph and the word on one line, the button as tall as
      // the icon buttons beside it.
      expect(wide!.height).toBe(24);
      expect(word!.top).toBeLessThan(glyph!.top + glyph!.height);
      expect(wide!.width).toBeGreaterThan(24 + word!.width);
      for (const [name, short] of [
        ["between", between!],
        ["narrow", narrow!],
        ["tight", tight!],
      ] as const) {
        const [mark, gone] = short.parts;
        expect(short.height, name).toBe(24);
        // The glyph is where it was, whole; the word is under the button's
        // own height, cut, and not a letter of it is beside the glyph.
        expect(mark!.width, name).toBe(16);
        expect(gone!.top - mark!.top, name).toBeGreaterThanOrEqual(20);
        expect(short.width, name).toBeLessThan(wide!.width);
      }
      // Once the name's head is being cut the control is the icon button.
      expect(narrow!.width).toBe(24);
      expect(tight!.width).toBe(24);
    }, 150_000);
  },
);
