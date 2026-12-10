/*
 * The seams between the window's panes are one line, and the right area's
 * extension page has no frame round it (project-items#141). Painted by
 * DevHub's own Electron from the real stylesheets, and read off the pixels:
 * what the eye sees, not what a rule says. The seam used to be the chrome's
 * colour either side of its hairline, a band of a second colour six pixels
 * wide; a page that is one web frame (the Review's) used to be ringed in the
 * accent, its one region always the current one. Then it was the line and a
 * five-pixel strip of ground to grab it by, which beside a page that is not
 * the ground's colour — a white web page in the browser — read as a gap
 * (project-items#190): the line is flush against both neighbours now.
 */

import { describe, expect, it } from "vitest";
import { paletteVariables } from "../../ipc/palette";
import {
  builtinThemes,
  shellPaletteOfTheme,
  terminalPaletteOfTheme,
  type Theme,
} from "../../model/themes/theme";
import { layOut, layoutCommand, type Painted } from "./layoutPage";

/**
 * The Agent's ground (`.agents-main`), the seam — as wide as main lays it,
 * `SEAM_LINE` in `main/shell/windowLayout.ts` — and the neighbour's.
 */
const AGENT = 27;
const SEAM = 1;
/** A neighbour that is not the ground's colour: a web page in the browser. */
const PAGE = "#fafafa";

/**
 * A seam between the Agent and a page. The right area's seam is as wide as
 * main says (`style`); a split's is as wide as the stylesheet makes it, so it
 * is given none.
 */
const seam = (
  name: string,
  scheme: string,
  classes: string,
  width = `width:${String(SEAM)}px;`,
) =>
  `<div data-measure data-pixels="${name}" data-shot="${name}" style="color-scheme:${scheme};display:flex;width:60px;height:40px">
    <div style="width:${AGENT}px;flex:none;background:var(--surface)"></div>
    <div class="split-seam terminal-seam" style="position:static;${width}height:40px;flex:none">
      <div class="split-divider${classes}" role="separator" tabindex="0"></div>
    </div>
    <div style="flex:1;background:${PAGE}"></div>
  </div>`;

/**
 * The seam beside an Agent that shows a terminal, in a theme: the window's
 * page wears the theme's shell palette (`paletteVariables`, as main writes
 * it), and the Agent's edge is the terminal's own ground — the theme's
 * terminal palette's background (`--terminal-background`, the pane's margin).
 */
const themedSeam = (name: string, theme: Theme) => {
  const palette = paletteVariables(shellPaletteOfTheme(theme))
    .map(([property, value]) => `${property}:${value}`)
    .join(";");
  const ground = terminalPaletteOfTheme(theme).background;
  return `<div data-measure data-pixels="${name}" data-shot="${name}" style="${palette};display:flex;width:60px;height:40px">
    <div style="width:${AGENT}px;flex:none;background:${ground}"></div>
    <div class="split-seam terminal-seam" style="position:static;width:${SEAM}px;height:40px;flex:none">
      <div class="split-divider" role="separator" tabindex="0"></div>
    </div>
    <div style="flex:1;background:var(--surface)"></div>
  </div>`;
};

const theme = (name: string): Theme => {
  const found = builtinThemes().find((one) => one.name === name);
  if (found === undefined) throw new Error(`no built-in theme ${name}`);
  return found;
};

/** Themes far from the stylesheet's defaults, one of each kind. */
const THEMED = ["Atom One Light", "Gruvbox Dark", "Nord"] as const;

const stacked = (name: string, scheme: string) =>
  `<div data-measure data-pixels="${name}" data-shot="${name}" style="color-scheme:${scheme};display:flex;flex-direction:column;width:40px;height:60px">
    <div style="height:${AGENT}px;flex:none;background:var(--surface)"></div>
    <div class="split-seam terminal-seam is-stacked" style="position:static;width:40px;height:${SEAM}px;flex:none">
      <div class="split-divider" role="separator" tabindex="0"></div>
    </div>
    <div style="flex:1;background:var(--surface)"></div>
  </div>`;

/** What the frame's document paints: anything else at its edge is a frame. */
const INSIDE = "#123456";
const frame = `<iframe srcdoc="<html style='background:${INSIDE}'></html>"></iframe>`;

const lonePage = (name: string, scheme: string) =>
  `<div data-measure class="side-page" style="color-scheme:${scheme};height:60px;width:80px">
    <div class="devhub-extension-page" data-keys="">
      <div class="devhub-extension-page-region" data-type="frame" data-current="">
        <div class="devhub-extension-page-frame" data-pixels="${name}" data-shot="${name}">${frame}</div>
      </div>
    </div>
  </div>`;

const splitPage = (name: string, scheme: string) =>
  `<div data-measure class="side-page" style="color-scheme:${scheme};height:60px;width:160px">
    <div class="devhub-extension-page" data-keys="">
      <div class="devhub-extension-page-split" data-direction="horizontal">
        <div class="devhub-extension-page-pane">
          <div class="devhub-extension-page-region" data-type="frame" data-current="">
            <div class="devhub-extension-page-frame" data-pixels="${name}" data-shot="${name}">${frame}</div>
          </div>
        </div>
        <div class="devhub-extension-page-pane">
          <div class="devhub-extension-page-region" data-type="frame">
            <div class="devhub-extension-page-frame">${frame}</div>
          </div>
        </div>
      </div>
    </div>
  </div>`;

type Sample = {
  readonly name: string;
  readonly variants: Readonly<Record<string, string>>;
};

/** Where a line of pixels is not the colour it starts with. */
const marks = (line: readonly string[]) =>
  line.flatMap((pixel, index) => (pixel === line[0] ? [] : [index]));

const edges = (painted: Painted) => [
  painted.row[0],
  painted.row.at(-1),
  painted.column[0],
  painted.column.at(-1),
];

describe("the seam's ground", () => {
  it("is every theme's terminal ground: the shell's surface and the terminal's background are one colour", () => {
    for (const one of builtinThemes()) {
      expect(shellPaletteOfTheme(one).surface, one.name).toBe(
        terminalPaletteOfTheme(one).background,
      );
    }
  });
});

describe.skipIf(layoutCommand === undefined)("divider and frame paint", () => {
  it("draws each seam as one line on the Agent's ground, and no frame round a lone page", async () => {
    const schemes = ["light", "dark"] as const;
    const { pixels, log } = await layOut(
      "divider",
      [
        "shell/styles/tokens.css",
        "shell/styles/shell.css",
        "shell/side/side.css",
        "editor/page/extensionPage/page.css",
      ],
      schemes
        .flatMap((scheme): Sample[] => [
          {
            name: `seam-${scheme}`,
            variants: {
              rest: seam(`terminal-${scheme}`, scheme, ""),
              dragged: seam(`dragged-${scheme}`, scheme, " is-dragging"),
              stacked: stacked(`stacked-${scheme}`, scheme),
            },
          },
          {
            name: `split-${scheme}`,
            variants: {
              rest: seam(`split-${scheme}`, scheme, "", "").replace(
                "split-seam terminal-seam",
                "split-seam",
              ),
            },
          },
          {
            name: `page-${scheme}`,
            variants: {
              lone: lonePage(`lone-${scheme}`, scheme),
              split: splitPage(`paned-${scheme}`, scheme),
            },
          },
        ])
        .concat([
          {
            name: "themed",
            variants: Object.fromEntries(
              THEMED.map((name) => [
                name,
                themedSeam(`themed-${name}`, theme(name)),
              ]),
            ),
          },
        ]),
      "1",
      process.env["DIVIDER_SHOTS"],
    );
    expect(pixels, log).toBeDefined();
    const shot = (name: string) => {
      const one = pixels![name];
      expect(one, name).toBeDefined();
      return one!;
    };
    for (const scheme of schemes) {
      // Beside a full Agent: the line is the Agent's own edge — one pixel
      // right where the Agent's view ends, so a band across the Agent
      // (the direct-talk one) reaches it with no gap
      // (project-items#178) — and the page beside it starts on the next
      // pixel, with no ground between (project-items#190). At rest and
      // while dragged.
      for (const name of [`terminal-${scheme}`, `dragged-${scheme}`]) {
        const { row } = shot(name);
        expect(marks(row).slice(0, 2), name).toEqual([AGENT, AGENT + 1]);
        expect(row[AGENT + 1], name).toBe(PAGE);
      }
      expect(shot(`dragged-${scheme}`).row[AGENT]).not.toBe(
        shot(`terminal-${scheme}`).row[AGENT],
      );
      // Under a split's Agent: the same, level.
      expect(marks(shot(`stacked-${scheme}`).column)).toEqual([AGENT]);
      // A split's seam, as wide as the stylesheet makes it: the line alone,
      // flush against the workbench on its left and the Agent on its right
      // — no strip of ground on either side (project-items#190).
      const split = shot(`split-${scheme}`).row;
      expect(marks(split).slice(0, 2)).toEqual([AGENT, AGENT + 1]);
      expect(split[AGENT + 1]).toBe(PAGE);
      // A page that is one frame: the frame's own pixels to its edges.
      expect(edges(shot(`lone-${scheme}`))).toEqual([
        INSIDE,
        INSIDE,
        INSIDE,
        INSIDE,
      ]);
      // Beside another region the current one still says so.
      expect(shot(`paned-${scheme}`).row[0]).not.toBe(INSIDE);
    }
    // Beside an Agent's terminal, in a theme: the terminal's ground runs up
    // to the one line, which is the Agent's own edge.
    for (const name of THEMED) {
      const { row } = shot(`themed-${name}`);
      expect(row[0], name).toBe(
        terminalPaletteOfTheme(theme(name)).background.toLowerCase(),
      );
      expect(marks(row), name).toEqual([AGENT]);
    }
  }, 150_000);
});
