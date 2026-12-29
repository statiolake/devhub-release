/**
 * The shell's palette: the colour theme DevHub wears, expressed as tokens.
 *
 * DevHub's chrome is in the same theme as its terminals and its Editor:
 * the one `[appearance] theme` selects. Main derives the four material
 * and ink anchors and the accent from that theme's sixteen colours
 * (`model/themes/theme.ts#shellPaletteOfTheme`) — never by reading CSS out of
 * a view.
 *
 * Few colours cross the wire: the anchors, the four severities, the
 * colours that mean one thing (the statuses, the two marks, the tab groups)
 * and the Editor's for code. Everything else DevHub draws is derived
 * from them in `tokens.css`, and they are mapped to it here, in one place, so that main (which writes the palette into the
 * page's HTML before the first paint) and the page (which updates it when the
 * theme changes) can never disagree about what a palette means.
 */
import type { ThemeKind } from "./themes/theme.js";

/** The Editor's colours for code (`ShellPalette.code`), by what each colours. */
export const CODE_COLORS = [
  "comment",
  "keyword",
  "string",
  "number",
  "type",
  "function",
  "variable",
  "property",
  "escape",
  "tag",
  "meta",
  "punctuation",
  "added-line",
  "removed-line",
  "added-text",
  "removed-text",
  "line-number",
  "line-number-current",
  "current-line",
  "match",
  "match-current",
  "selection",
] as const;

export type CodeColor = (typeof CODE_COLORS)[number];

/**
 * The colours that mean one thing wherever they are drawn
 * (`model/themes/meaningColours.ts`): DevHub's hues, at the theme's tone,
 * readable on its ground.
 */
export interface MeaningColours {
  /** An Agent's status, as a mark and as a word. */
  readonly working: string;
  readonly waiting: string;
  readonly idle: string;
  readonly done: string;
  /** A pinned task's edge and pin. */
  readonly pinned: string;
  /** The tie between two bound panes. */
  readonly bond: string;
  /** The tab groups, `--group-1` on. */
  readonly groups: readonly string[];
}

export interface ShellPalette extends MeaningColours {
  /** Which half of every `light-dark()` token in `tokens.css` applies. */
  readonly base: ThemeKind;
  /** The Workbench's editor background: the ground content is drawn on. */
  readonly surface: string;
  /** The frame: the Sidebar, the title band and the window's ground. */
  readonly chrome: string;
  /** The Workbench's foreground: every ink and hairline is derived from it. */
  readonly ink: string;
  /**
   * The theme's link colour, opaque over the surface: focus rings, the
   * selected mark, links, and the fill of a primary button.
   */
  readonly accent: string;
  /** What is drawn on the accent: the button's ink, or the surface. */
  readonly accentInk: string;
  /**
   * The four severities (`docs/design-language.md`, "Severity"): the
   * theme's red, yellow, blue and its comment colour, each read at 5:1 on
   * the surface (4.5:1 on its own wash). The Editor's diagnostics, a notice, a failed tool and a
   * destructive button are drawn in these, so one error is one red.
   */
  readonly error: string;
  readonly warning: string;
  readonly info: string;
  readonly hint: string;
  /** The Editor's syntax and diff colours (`model/themes/codeRoles.ts`). */
  readonly code: Readonly<Record<CodeColor, string>>;
}

/**
 * A colour DevHub is willing to put into a stylesheet.
 *
 * The values originate in a theme extension, which is not DevHub's code, and
 * they are written into CSS text before the first paint. Anything that is not
 * plainly a colour is refused rather than escaped: there is no legitimate theme
 * colour this rejects, and no string this accepts can end a declaration.
 */
const COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\([0-9.,%\s/]+\))$/;

export function isPaletteColor(value: string): boolean {
  return COLOR.test(value);
}

/** The properties the palette's roles are drawn by, but the tab groups', by which of them an extension's frame is told too. */
const ROLE_PROPERTIES = {
  shared: {
    "color-scheme": "base",
    "--chrome": "chrome",
    "--surface": "surface",
    "--primary": "ink",
    "--accent": "accent",
    "--accent-ink": "accentInk",
    "--severity-error": "error",
    "--severity-warning": "warning",
    "--severity-info": "info",
    "--severity-hint": "hint",
    "--status-working": "working",
    "--status-waiting": "waiting",
    "--status-idle": "idle",
    "--status-done": "done",
  },
  own: { "--pinned": "pinned", "--bond": "bond" },
} as const satisfies Readonly<
  Record<string, Readonly<Record<string, keyof ShellPalette>>>
>;

/**
 * The custom properties one palette sets, as CSS declarations.
 *
 * The anchors, the four severities and the colours that mean one thing, and
 * no more. `tokens.css` already derives every hairline, wash and
 * secondary ink from `--primary`, `--raised`/`--sunken` from `--surface`, and
 * `--focus-ring` and every accent tint from `--accent`, because those
 * relationships are the same on any material — so a theme only has to say
 * where the anchors are and the derivation is untouched. That is also what
 * keeps Increase Contrast working: it adjusts the strengths, in the one place
 * they are written, and a palette never overrides it.
 *
 * `color-scheme` is the most load-bearing: it decides which half of every
 * remaining `light-dark()` token applies — the status colours, the shadows,
 * the ink strengths — so a theme that only flips light to dark is already
 * right after this line alone.
 */
export function paletteVariables(
  palette: ShellPalette,
): ReadonlyArray<readonly [string, string]> {
  return [
    ...Object.entries({
      ...ROLE_PROPERTIES.shared,
      ...ROLE_PROPERTIES.own,
    }).map(([name, role]) => [name, palette[role]] as const),
    ...palette.groups.map(
      (colour, index) => [`--group-${String(index + 1)}`, colour] as const,
    ),
  ];
}

/** The custom property of one of the Editor's colours for code. */
const codeProperty = (name: CodeColor) => `--code-${name}` as const;

/** The Editor's colours for code, as custom properties (`--code-<name>`). */
export function codeVariables(
  palette: ShellPalette,
): ReadonlyArray<readonly [string, string]> {
  return CODE_COLORS.map(
    (name) => [codeProperty(name), palette.code[name]] as const,
  );
}

/**
 * What a page's root says once a palette is on it: the window has no material
 * to show through the chrome, which the styles keyed on this paint instead.
 */
export const NO_MATERIAL = ["data-window-material", "none"] as const;

/**
 * The palette as a stylesheet, for a page that has not run any script yet.
 *
 * Main puts this in the page's `<head>` as it serves it, which is what makes
 * the window come up in the theme it quit in instead of flashing a default and
 * correcting itself once the first snapshot arrives.
 */
export function paletteStyleSheet(palette: ShellPalette): string {
  return rootRule([...paletteVariables(palette), ...codeVariables(palette)]);
}

/**
 * What an extension's web frame is told of the appearance, of all that is
 * set on a page's root (`shell/appearance.ts`): the palette's roles that are
 * public tokens of the UI parts (`frameParts/names.ts`), the Editor's
 * colours for code, and the terminal's face, size and line.
 */
export const APPEARANCE_PROPERTIES: readonly string[] = [
  ...Object.keys(ROLE_PROPERTIES.shared),
  ...CODE_COLORS.map(codeProperty),
  "--font-mono",
  "--code-size",
  "--leading-code",
];

/**
 * DevHub's properties as an extension's web frame has them: `--dh-*`, the
 * names of the UI parts' tokens (`frameParts/names.ts`).
 * What is not a frame's to know (`APPEARANCE_PROPERTIES`) is left out.
 */
export function frameProperties(
  properties: ReadonlyArray<readonly [string, string]>,
): ReadonlyArray<readonly [string, string]> {
  return properties
    .filter(([name]) => APPEARANCE_PROPERTIES.includes(name))
    .map(([name, value]) => [
      name.startsWith("--") ? `--dh-${name.slice(2)}` : name,
      value,
    ]);
}

/** Custom properties as the root rule a page's `<head>` carries. */
export function rootRule(
  variables: readonly (readonly [string, string])[],
): string {
  const declarations = variables
    .map(([name, value]) => `${name}: ${value};`)
    .join("\n  ");
  return `:root {\n  ${declarations}\n}`;
}
