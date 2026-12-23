import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contrast, distance, hexOf, parseHex } from "./color.js";
import {
  GROUP_COLOURS,
  MEANING_COLOURS,
  meaningColoursOf,
  type MeaningName,
} from "./meaningColours.js";
import { builtinThemes, shellPaletteOfTheme, themeKindOf } from "./theme.js";

const TOKENS = readFileSync(
  join(__dirname, "..", "..", "shell", "styles", "tokens.css"),
  "utf8",
);

/** The pair `tokens.css` falls back to for `name`. */
function fallback(name: string): readonly [string, string] {
  const found = new RegExp(
    `${name}: light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\);`,
    "u",
  ).exec(TOKENS);
  if (found === null) throw new Error(`${name} is not a light-dark pair`);
  return [found[1]!, found[2]!];
}

const TOKEN_OF: Readonly<Record<MeaningName, string>> = {
  working: "--status-working",
  waiting: "--status-waiting",
  idle: "--status-idle",
  done: "--status-done",
  pinned: "--pinned",
  bond: "--bond",
};

/** `hex` as an eye that does not tell red from green sees it (Machado et al. 2009, deuteranopia). */
function withoutRedGreen(hex: string): string {
  const linear = (v: number) =>
    v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const encoded = (v: number) => {
    const c = Math.min(1, Math.max(0, v));
    return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
  };
  const { r, g, b } = parseHex(hex);
  const [R, G, B] = [linear(r), linear(g), linear(b)];
  return hexOf({
    r: encoded(0.367322 * R + 0.860646 * G - 0.227968 * B),
    g: encoded(0.280085 * R + 0.672501 * G + 0.047413 * B),
    b: encoded(-0.01182 * R + 0.04294 * G + 0.968881 * B),
  });
}

/** The least distance between two of `colours`, as `seen`. */
function apart(
  colours: readonly string[],
  seen: (hex: string) => string = (hex) => hex,
): number {
  let least = Infinity;
  for (let a = 0; a < colours.length; a += 1)
    for (let b = a + 1; b < colours.length; b += 1)
      least = Math.min(least, distance(seen(colours[a]!), seen(colours[b]!)));
  return least;
}

/** The least distance from one of `these` to one of `those`. */
function between(these: readonly string[], those: readonly string[]): number {
  let least = Infinity;
  for (const one of these)
    for (const other of those) least = Math.min(least, distance(one, other));
  return least;
}

describe("the colours that mean one thing", () => {
  it("are, in `tokens.css`, the ones written here: one fact, read twice", () => {
    for (const name of Object.keys(MEANING_COLOURS) as MeaningName[])
      expect(fallback(TOKEN_OF[name]), name).toEqual(MEANING_COLOURS[name]);
    GROUP_COLOURS.forEach((pair, index) =>
      expect(fallback(`--group-${String(index + 1)}`)).toEqual(pair),
    );
  });

  it("are exactly those in DevHub's own two themes", () => {
    for (const name of ["DevHub Light", "DevHub Dark"]) {
      const theme = builtinThemes().find((one) => one.name === name)!;
      const side = themeKindOf(theme) === "dark" ? 1 : 0;
      const given = meaningColoursOf(theme);
      for (const key of Object.keys(MEANING_COLOURS) as MeaningName[])
        expect(given[key], `${name} ${key}`).toBe(MEANING_COLOURS[key][side]);
      expect(given.groups, name).toEqual(
        GROUP_COLOURS.map((pair) => pair[side]),
      );
    }
  });

  // The groups keep the step between them, so on a ground in the middle,
  // where no ink reaches 4.5, they stop short of it together.
  const MIDDLE = ["Blue Dolphin", "Fairyfloss"];

  it("read on the ground of every built-in theme: a status and a group as text, a mark as a mark", () => {
    for (const theme of builtinThemes()) {
      const given = meaningColoursOf(theme);
      for (const one of [
        given.working,
        given.waiting,
        given.idle,
        given.done,
        ...(MIDDLE.includes(theme.name) ? [] : given.groups),
      ])
        expect(
          contrast(one, theme.background),
          `${theme.name} ${one}`,
        ).toBeGreaterThanOrEqual(4.45);
      for (const key of ["pinned", "bond"] as const)
        expect(
          contrast(given[key], theme.background),
          `${theme.name} ${key}`,
        ).toBeGreaterThanOrEqual(2.95);
    }
  });

  it("stay apart in every built-in theme: the four statuses, and the six groups", () => {
    for (const theme of builtinThemes()) {
      const given = meaningColoursOf(theme);
      expect(
        apart([given.working, given.waiting, given.idle, given.done]),
        `${theme.name} statuses`,
      ).toBeGreaterThanOrEqual(0.04);
      expect(
        apart(given.groups),
        `${theme.name} groups`,
      ).toBeGreaterThanOrEqual(0.025);
    }
  });

  // Six quiet hues at one lightness are, to an eye that does not tell red
  // from green, three pairs of one colour. With the step in lightness no
  // two are, in any theme.
  it("keep the groups apart for an eye that does not tell red from green", () => {
    for (const theme of builtinThemes())
      expect(
        apart(meaningColoursOf(theme).groups, withoutRedGreen),
        theme.name,
      ).toBeGreaterThanOrEqual(0.02);
    for (const side of [0, 1] as const)
      expect(
        apart(
          GROUP_COLOURS.map((pair) => pair[side]),
          withoutRedGreen,
        ),
      ).toBeGreaterThanOrEqual(0.05);
  });

  // A theme's severities are its own colours and may fall anywhere, so a
  // group cannot be kept off them in every theme; a group is never drawn
  // where a severity is (a tab's chip against a diagnostic's ink). What
  // holds: in DevHub's own themes they are apart, and the themes where one
  // group comes close to one severity are these and no more.
  it("keep the groups off the severities in DevHub's themes, and say where they come close", () => {
    const close: string[] = [];
    for (const theme of builtinThemes()) {
      const palette = shellPaletteOfTheme(theme);
      const gap = between(meaningColoursOf(theme).groups, [
        palette.error,
        palette.warning,
        palette.info,
      ]);
      if (theme.name.startsWith("DevHub "))
        expect(gap, theme.name).toBeGreaterThanOrEqual(0.04);
      if (gap < 0.03) close.push(theme.name);
    }
    expect(close).toEqual([
      "Blue Dolphin",
      "Gruvbox Material Dark",
      "Kanagawabones",
      "Mellow",
      "Spacegray Bright",
      "Vesper",
    ]);
  });
});
