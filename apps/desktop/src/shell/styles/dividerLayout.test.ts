/*
 * The seams between a tree's panes are one line (`PaneSeam.tsx`), and an
 * extension page's pane has no frame round it (project-items#141). Painted by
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
 * `PANE_SEAM` in `model/windowLayout.ts` — and the neighbour's.
 */
const AGENT = 27;
const SEAM = 1;
/** A neighbour that is not the ground's colour: a web page in the browser. */
const PAGE = "#fafafa";

/**
 * A seam between the Agent and a page, as the tree lays them: the places
 * `SEAM` apart, the seam's grab at its line (`PaneSeam`).
 */
const paneSeam = (dragging: boolean) =>
  `<div class="mac-sash pane-border" data-axis="row"${dragging ? ' data-dragging=""' : ""} style="left:${String(AGENT)}px;top:0;height:40px"></div>`;

const seam = (name: string, scheme: string, dragging: boolean) =>
  `<div data-measure data-pixels="${name}" data-shot="${name}" style="color-scheme:${scheme};position:relative;width:60px;height:40px;background:var(--surface)">
    <div style="position:absolute;left:0;top:0;width:${String(AGENT)}px;height:40px;background:var(--surface)"></div>
    <div style="position:absolute;left:${String(AGENT + SEAM)}px;right:0;top:0;height:40px;background:${PAGE}"></div>
    ${paneSeam(dragging)}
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
  return `<div data-measure data-pixels="${name}" data-shot="${name}" style="${palette};position:relative;width:60px;height:40px;background:var(--surface)">
    <div style="position:absolute;left:0;top:0;width:${String(AGENT)}px;height:40px;background:${ground}"></div>
    <div style="position:absolute;left:${String(AGENT + SEAM)}px;right:0;top:0;height:40px;background:var(--surface)"></div>
    ${paneSeam(false)}
  </div>`;
};

const theme = (name: string): Theme => {
  const found = builtinThemes().find((one) => one.name === name);
  if (found === undefined) throw new Error(`no built-in theme ${name}`);
  return found;
};

/** Themes far from the stylesheet's defaults, one of each kind. */
const THEMED = ["Atom One Light", "Gruvbox Dark", "Nord"] as const;

/** What the frame's document paints: anything else at its edge is a frame. */
const INSIDE = "#123456";
const frame = `<iframe srcdoc="<html style='background:${INSIDE}'></html>"></iframe>`;

const lonePage = (name: string, scheme: string) =>
  `<div data-measure class="page-host-page" style="color-scheme:${scheme};height:60px;width:80px">
    <div class="devhub-extension-page" data-keys="">
      <div class="devhub-extension-page-region" data-type="frame" data-current="">
        <div class="devhub-extension-page-frame" data-pixels="${name}" data-shot="${name}">${frame}</div>
      </div>
    </div>
  </div>`;

const splitPage = (name: string, scheme: string) =>
  `<div data-measure class="page-host-page" style="color-scheme:${scheme};height:60px;width:160px">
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
  it("draws nothing in the gap between panes until it is dragged, and no frame round a lone page", async () => {
    const schemes = ["light", "dark"] as const;
    const { pixels, log } = await layOut(
      "divider",
      [
        "shell/styles/tokens.css",
        "shell/styles/shell.css",
        "shell/styles/macos.css",
        "shell/pane/panePage.css",
        "shell/pageHost/pageHost.css",
        "editor/page/extensionPage/page.css",
      ],
      schemes
        .flatMap((scheme): Sample[] => [
          {
            name: `seam-${scheme}`,
            variants: {
              rest: seam(`terminal-${scheme}`, scheme, false),
              dragged: seam(`dragged-${scheme}`, scheme, true),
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
      // Between two panes there is the gap and nothing drawn in it: at rest
      // the seam's grab paints no pixel, so the row changes only where the
      // page beside begins. Dragged, the grab draws its line in the gap.
      const rest = shot(`terminal-${scheme}`).row;
      expect(marks(rest)[0], `terminal-${scheme}`).toBe(AGENT + SEAM);
      expect(rest[AGENT + SEAM], `terminal-${scheme}`).toBe(PAGE);
      expect(shot(`dragged-${scheme}`).row, `dragged-${scheme}`).not.toEqual(
        rest,
      );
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
    // to the gap.
    for (const name of THEMED) {
      const { row } = shot(`themed-${name}`);
      expect(row[0], name).toBe(
        terminalPaletteOfTheme(theme(name)).background.toLowerCase(),
      );
      // And no line at its edge: the gap beside it is the same ground here.
      expect(marks(row), name).toEqual([]);
    }
  }, 150_000);
});
