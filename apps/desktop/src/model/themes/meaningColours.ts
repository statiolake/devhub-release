/**
 * The colours that mean one thing wherever they are drawn
 * (`docs/design-language.md`, "Colour"): an Agent's four statuses, a pinned
 * task, the tie between two bound panes, and the six tab groups.
 *
 * Their hues are DevHub's and no theme's. A hue here is a meaning (green is
 * idle and open, purple is done and merged), and a terminal palette does not
 * keep its slots to their names: a theme whose green is a teal would draw
 * idle and waiting in one colour. What a theme gives is the tone: each is
 * made as quiet as the theme's own colours are, and is moved in lightness
 * until it reads on the theme's ground. So in DevHub's own two themes they
 * are exactly the colours written here.
 */

import { clamp } from "../clamp.js";
import {
  contrast,
  hexOfOklch,
  isDark,
  oklchOf,
  withContrast,
  HUE_SLOTS,
  TEXT_CONTRAST,
  clearer,
} from "./color.js";
import { DEVHUB_THEMES } from "./devhubThemes.js";
import type { MeaningColours } from "../palette.js";
import type { Theme } from "./theme.js";

/** One colour for a light ground and one for a dark. */
type Pair = readonly [light: string, dark: string];

/** The statuses and the two marks, as `tokens.css` falls back to them. */
export const MEANING_COLOURS = {
  working: ["#b25000", "#ff9f0a"],
  waiting: ["#0a66d0", "#0a84ff"],
  idle: ["#1d7f36", "#30d158"],
  done: ["#8250df", "#a371f7"],
  pinned: ["#9a7400", "#ffd60a"],
  bond: ["#a67c00", "#f0c800"],
} as const satisfies Readonly<Record<string, Pair>>;

export type MeaningName = keyof typeof MEANING_COLOURS;

/**
 * The tab groups: five quiet hues a sixth of the wheel apart or more, and a
 * grey. Every other hue is a step lighter and the grey is between, so two
 * groups side by side differ in lightness as well as in hue, which is what
 * is left of a hue to an eye that does not tell red from green.
 */
export const GROUP_COLOURS: readonly Pair[] = [
  ["#7b6b99", "#d1c0f4"],
  ["#255c62", "#79b0b6"],
  ["#95637a", "#f0b8d1"],
  ["#4a5931", "#9bac81"],
  ["#916c4e", "#eac1a1"],
  ["#5b646f", "#afb9c3"],
];

/** A status is read as a mark and as a word; a mark alone needs less. */
const MARK = 3;
const RATIO: Readonly<Record<MeaningName, number>> = {
  working: TEXT_CONTRAST,
  waiting: TEXT_CONTRAST,
  idle: TEXT_CONTRAST,
  done: TEXT_CONTRAST,
  pinned: MARK,
  bond: MARK,
};

/** How strong a theme's six hues are, on average: its chroma in OKLCH. */
function strength(theme: Theme): number {
  const hues = HUE_SLOTS.map(
    (index) => oklchOf(theme.palette[index] ?? theme.foreground).c,
  );
  return hues.reduce((sum, c) => sum + c, 0) / hues.length;
}

/** The colours of `theme`: DevHub's hues at the theme's tone, readable on its ground. */
export function meaningColoursOf(theme: Theme): MeaningColours {
  const ground = theme.background;
  const side = isDark(ground) ? 1 : 0;
  const own = DEVHUB_THEMES.find(
    (one) => isDark(one.background) === isDark(ground),
  );
  // Never stronger than in DevHub's own theme, and never under half of it:
  // a grey would no longer be told from its neighbour.
  const quiet =
    own === undefined ? 1 : clamp(strength(theme) / strength(own), 0.5, 1);
  const toned = (pair: Pair, ratio: number, strength = quiet): string => {
    const lch = oklchOf(pair[side]);
    return withContrast(
      hexOfOklch({ ...lch, c: lch.c * strength }),
      ground,
      ratio,
    );
  };
  const named = Object.fromEntries(
    (Object.keys(MEANING_COLOURS) as MeaningName[]).map((name) => [
      name,
      toned(MEANING_COLOURS[name], RATIO[name]),
    ]),
  ) as Record<MeaningName, string>;
  return {
    ...named,
    groups: groupColours(ground, side),
  };
}

/**
 * The six groups on `ground`. A group's chip carries its name in the
 * ground's colour, so each reads as text does. They are moved in lightness
 * together, by the one step that brings the weakest of them there, so
 * what tells one from another is kept; and only as far as all six are
 * still colours, on a ground in the middle that nothing reads well on.
 * They are quiet as they are, and are not toned.
 */
function groupColours(ground: string, side: 0 | 1): string[] {
  // Towards whichever end of lightness the ground is further from: a ground
  // in the middle is dark by its kind and still reads best under a darker ink.
  const away = clearer("#ffffff", "#000000", ground) === "#ffffff" ? 1 : -1;
  const own = GROUP_COLOURS.map((pair) => oklchOf(pair[side]));
  let moved = GROUP_COLOURS.map((pair) => pair[side]);
  for (let step = 1; step <= 50; step += 1) {
    if (moved.every((one) => contrast(one, ground) >= TEXT_CONTRAST)) break;
    const lightness = own.map((lch) => lch.l + (away * step) / 100);
    // As far as all six are still colours: past that they are one white.
    if (lightness.some((l) => l > 0.95 || l < 0.15)) break;
    moved = own.map((lch, index) =>
      hexOfOklch({ ...lch, l: lightness[index]! }),
    );
  }
  return moved;
}
