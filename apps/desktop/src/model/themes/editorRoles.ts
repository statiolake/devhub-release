/**
 * The Editor's colours, from DevHub's theme (`docs/themes.md` "The
 * Editor's colours"), mapped the way a VS Code theme states them: the
 * workbench colours by their VS Code ids (`editor.background`,
 * `editor.selectionBackground`, `editor.lineHighlightBackground`,
 * `editorLineNumber.foreground`, `statusBar.background`, …) and the token
 * colours by TextMate scopes (`comment`, `keyword`, `string`,
 * `constant.numeric`, `entity.name.function`, …).
 *
 * A DevHub theme is a terminal palette — sixteen ANSI colours, the ground,
 * the text, the cursor and the selection — so the step from it to a VS
 * Code theme is fixed here:
 *
 * - **Syntax hues** come from the six hue slots (red, green, yellow, blue,
 *   magenta, cyan), each the theme's own colour where it reads on the
 *   ground (4.5:1), else its bright variant, else lifted until it reads. A
 *   slot with no hue (grey where a colour should be) or a copy of another is
 *   given its canonical hue; a theme grey on purpose stays grey and tells
 *   keywords by weight. Which slot is which scope is what the well-known
 *   VS Code themes agree on (Dark+, One Dark Pro, Tokyo Night, Catppuccin):
 *   keywords magenta, functions blue, types yellow, strings green, numbers
 *   and constants orange (made between red and yellow), escapes and regexps
 *   cyan.
 * - **Comments** are ANSI 8, the terminal's own dim colour, when it sits
 *   between the ground and the text, at 3:1; line numbers quieter still.
 * - **Grounds** — the current line, the status bar, the bracket match — are
 *   the background mixed toward the text in OKLab, so they separate
 *   without a new hue. The selection is the theme's own while the text
 *   still reads on it.
 *
 * Pure: the same theme always gives the same colours. `monacoTheme.ts`
 * makes Monaco's theme and the page's own colours from them.
 */

import {
  contrast,
  distance,
  hexOfOklch,
  mix,
  oklchOf,
  withContrast,
  type Oklch,
  HUE_SLOTS,
  TEXT_CONTRAST,
} from "./color.js";
import type { Theme } from "./theme.js";

/** One token colour rule, as a VS Code theme's `tokenColors` states it. */
export interface TokenColor {
  /** TextMate scopes; a rule matches a scope and every scope under it. */
  readonly scope: readonly string[];
  readonly foreground: string;
  readonly fontStyle?: "italic" | "bold";
}

/**
 * The workbench colours the Editor wears, by their VS Code ids. Every
 * value is `#rrggbb`.
 */
export interface EditorColors {
  readonly "editor.background": string;
  readonly "editor.foreground": string;
  /** Punctuation and operators: the text a step toward the ground. */
  readonly "editor.foreground.muted": string;
  readonly "editorLineNumber.foreground": string;
  readonly "editorLineNumber.activeForeground": string;
  readonly "editor.lineHighlightBackground": string;
  readonly "editor.selectionBackground": string;
  /** Every match of the last search. */
  readonly "editor.findMatchHighlightBackground": string;
  /** The match being typed toward (incsearch). */
  readonly "editor.findMatchBackground": string;
  /** A range flashed for a moment: the yanked text. */
  readonly "editor.rangeHighlightBackground": string;
  readonly "editorCursor.foreground": string;
  /** The character under a block cursor. */
  readonly "editorCursor.background": string;
  readonly "editorWhitespace.foreground": string;
  readonly "editorIndentGuide.background1": string;
  readonly "editorIndentGuide.activeBackground1": string;
  readonly "editorBracketMatch.background": string;
  /** Between windows, around the command line. */
  readonly "editorGroup.border": string;
  /** The current window's status line. */
  readonly "statusBar.background": string;
  readonly "statusBar.foreground": string;
  /** Every other window's status line. */
  readonly "tab.inactiveBackground": string;
  readonly "tab.inactiveForeground": string;
  readonly focusBorder: string;
  readonly "editorError.foreground": string;
  readonly "editorWarning.foreground": string;
  readonly "editorInfo.foreground": string;
  readonly "editorHint.foreground": string;
  /**
   * A diff's grounds (the `diffView`): an added and a removed line, and the
   * characters changed within one, deeper.
   */
  readonly "diffEditor.insertedLineBackground": string;
  readonly "diffEditor.removedLineBackground": string;
  readonly "diffEditor.insertedTextBackground": string;
  readonly "diffEditor.removedTextBackground": string;
}

export interface EditorRoles {
  readonly colors: EditorColors;
  readonly tokenColors: readonly TokenColor[];
}

/** Comments are meant to recede, not to vanish: AA for large text. */
const COMMENT_CONTRAST = 3;
/** Line numbers and fold markers: present, below comments. */
const SUBTLE_CONTRAST = 2.2;

/** The hue each ANSI slot is meant to have, in OKLCH degrees. */
const CANONICAL_HUE: Readonly<Record<number, number>> = {
  1: 27, // red
  2: 145, // green
  3: 95, // yellow
  4: 255, // blue
  5: 330, // magenta
  6: 200, // cyan
};

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/**
 * One hue slot's syntax colour: the normal variant when it reads, else the
 * bright one, lifted to `TEXT_CONTRAST` if neither does. A theme's own colour
 * is never changed when it already reads.
 */
function readable(normal: string, bright: string, bg: string): string {
  if (contrast(normal, bg) >= TEXT_CONTRAST) return normal;
  if (contrast(bright, bg) >= TEXT_CONTRAST) return bright;
  const better = contrast(normal, bg) >= contrast(bright, bg) ? normal : bright;
  return withContrast(better, bg, TEXT_CONTRAST);
}

/**
 * The six hue slots, repaired: a slot with no hue of its own (chroma near
 * zero) in a theme whose other slots have one, or one that is the same colour
 * as a slot before it, gets its canonical hue at the theme's typical
 * lightness and chroma. A theme that is grey on purpose (most slots without
 * chroma) is left grey: its roles are then told apart by weight and slant.
 */
function hueSlots(theme: Theme): {
  readonly colors: Readonly<Record<number, string>>;
  readonly monochrome: boolean;
} {
  const raw = HUE_SLOTS.map((slot) =>
    readable(
      theme.palette[slot] ?? theme.foreground,
      theme.palette[slot + 8] ?? theme.foreground,
      theme.background,
    ),
  );
  const lch = raw.map(oklchOf);
  const chromas = lch.map((value) => value.c);
  const typical: Oklch = {
    l: median(lch.map((value) => value.l)),
    c: Math.max(0.08, median(chromas)),
    h: 0,
  };
  const monochrome = chromas.filter((c) => c < 0.03).length >= 4;
  const colors: Record<number, string> = {};
  HUE_SLOTS.forEach((slot, index) => {
    let color = raw[index] ?? theme.foreground;
    if (!monochrome) {
      const greyed = (lch[index]?.c ?? 0) < 0.03;
      const duplicate = HUE_SLOTS.slice(0, index).some(
        (earlier) => distance(colors[earlier] ?? "", color) < 0.04,
      );
      if (greyed || duplicate) {
        color = withContrast(
          hexOfOklch({ ...typical, h: CANONICAL_HUE[slot] ?? 0 }),
          theme.background,
          TEXT_CONTRAST,
        );
      }
    }
    colors[slot] = color;
  });
  return { colors, monochrome };
}

/** `a` and `b` interpolated in OKLCH, the hue the short way round. */
function between(a: string, b: string, t: number): string {
  const x = oklchOf(a);
  const y = oklchOf(b);
  let dh = y.h - x.h;
  if (dh > 180) dh -= 360;
  if (dh < -180) dh += 360;
  return hexOfOklch({
    l: x.l + (y.l - x.l) * t,
    c: x.c + (y.c - x.c) * t,
    h: (x.h + dh * t + 360) % 360,
  });
}

export function editorRoles(theme: Theme): EditorRoles {
  const bg = theme.background;
  const fg = theme.foreground;
  const { colors: hues, monochrome } = hueSlots(theme);
  const red = hues[1] ?? fg;
  const green = hues[2] ?? fg;
  const yellow = hues[3] ?? fg;
  const blue = hues[4] ?? fg;
  const magenta = hues[5] ?? fg;
  const cyan = hues[6] ?? fg;
  const orange = withContrast(between(red, yellow, 0.5), bg, TEXT_CONTRAST);

  // ANSI 8 is the terminal's own "dim" colour and what most terminal themes
  // mean comments to be; it is used when it sits between the ground and the
  // text, else the foreground half-way to the background.
  const brightBlack = theme.palette[8] ?? mix(fg, bg, 0.45);
  const comment = withContrast(
    contrast(brightBlack, bg) < contrast(fg, bg) * 0.85 &&
      distance(brightBlack, bg) > 0.05
      ? brightBlack
      : mix(fg, bg, 0.45),
    bg,
    COMMENT_CONTRAST,
  );
  const lineNumber = withContrast(mix(comment, bg, 0.3), bg, SUBTLE_CONTRAST);

  // The theme's selection when the text still reads on it (a terminal's
  // selection may be meant to swap the text's colour too, as Catppuccin's
  // is); else the ground tinted toward a blueish foreground, as far as the
  // text keeps 3.5:1.
  const ownSelection = theme.selectionBackground;
  let selection = ownSelection;
  if (contrast(fg, ownSelection) < 3.5 || distance(ownSelection, bg) <= 0.04) {
    const tint = mix(fg, blue, 0.6);
    selection = mix(bg, tint, 0.06);
    for (let amount = 0.24; amount > 0.06; amount -= 0.02) {
      const candidate = mix(bg, tint, amount);
      if (contrast(fg, candidate) >= 3.5) {
        selection = candidate;
        break;
      }
    }
  }

  const keyword = monochrome ? fg : magenta;
  const member = withContrast(mix(blue, fg, 0.45), bg, TEXT_CONTRAST);
  const muted = mix(fg, bg, 0.25);
  const rule = (
    scope: readonly string[],
    foreground: string,
    fontStyle?: "italic" | "bold",
  ): TokenColor => ({
    scope,
    foreground,
    ...(fontStyle === undefined ? {} : { fontStyle }),
  });

  return {
    colors: {
      "editor.background": bg,
      "editor.foreground": fg,
      "editor.foreground.muted": muted,
      "editorLineNumber.foreground": lineNumber,
      "editorLineNumber.activeForeground": fg,
      "editor.lineHighlightBackground": mix(bg, fg, 0.07),
      "editor.selectionBackground": selection,
      "editor.findMatchHighlightBackground": mix(bg, yellow, 0.3),
      "editor.findMatchBackground": orange,
      "editor.rangeHighlightBackground": blue,
      "editorCursor.foreground": theme.cursor,
      "editorCursor.background": theme.cursorText,
      "editorWhitespace.foreground": mix(bg, fg, 0.18),
      "editorIndentGuide.background1": mix(bg, fg, 0.18),
      "editorIndentGuide.activeBackground1": mix(bg, fg, 0.28),
      "editorBracketMatch.background": mix(bg, fg, 0.2),
      "editorGroup.border": mix(bg, fg, 0.28),
      "statusBar.background": mix(bg, fg, 0.13),
      "statusBar.foreground": fg,
      "tab.inactiveBackground": mix(bg, fg, 0.07),
      "tab.inactiveForeground": comment,
      focusBorder: blue,
      "editorError.foreground": red,
      "editorWarning.foreground": yellow,
      "editorInfo.foreground": blue,
      "editorHint.foreground": comment,
      // Grounds, so the text keeps its colours on them.
      "diffEditor.insertedLineBackground": mix(bg, green, 0.14),
      "diffEditor.removedLineBackground": mix(bg, red, 0.14),
      "diffEditor.insertedTextBackground": mix(bg, green, 0.3),
      "diffEditor.removedTextBackground": mix(bg, red, 0.3),
    },
    tokenColors: [
      rule(["comment"], comment, "italic"),
      // In a grey theme there is no hue to tell keywords by.
      rule(["keyword", "storage"], keyword, monochrome ? "bold" : undefined),
      rule(["keyword.operator", "punctuation"], muted),
      rule(["string"], green),
      rule(["constant.character.escape", "string.regexp"], cyan),
      rule(["invalid"], red),
      rule(["constant.numeric", "constant.language", "constant"], orange),
      rule(
        ["entity.name.type", "support.type", "entity.name.namespace"],
        yellow,
      ),
      rule(["entity.name.function", "support.function"], blue),
      rule(["variable"], fg),
      rule(["variable.language", "support.variable"], red),
      rule(["entity.name.tag"], keyword),
      rule(["entity.other.attribute-name", "variable.other.property"], member),
      rule(["meta.annotation", "meta.preprocessor"], cyan),
      rule(["markup.italic"], fg, "italic"),
      rule(["markup.bold"], fg, "bold"),
      rule(["markup.heading"], keyword, "bold"),
    ],
  };
}

/**
 * The token colour a scope takes, as VS Code picks it: the rule whose
 * scope is the longest prefix of it (`constant.numeric` before
 * `constant`).
 */
export function tokenColorFor(
  rules: readonly TokenColor[],
  scope: string,
): TokenColor | undefined {
  let best: TokenColor | undefined;
  let length = -1;
  for (const rule of rules) {
    for (const prefix of rule.scope) {
      if (
        (scope === prefix || scope.startsWith(`${prefix}.`)) &&
        prefix.length > length
      ) {
        best = rule;
        length = prefix.length;
      }
    }
  }
  return best;
}

/** What is drawn as code of `scope` is, in one colour. */
export function scopeColour(
  { colors, tokenColors }: EditorRoles,
  scope: string,
): string {
  return (
    tokenColorFor(tokenColors, scope)?.foreground ?? colors["editor.foreground"]
  );
}
