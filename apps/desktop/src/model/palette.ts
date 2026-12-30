/**
 * The shell's palette: the colour theme DevHub wears, expressed as tokens, the
 * same as its terminals' and its Editor's: the one `[appearance] theme` selects
 * (`model/themes/theme.ts#shellPaletteOfTheme`).
 *
 * Few colours cross the wire. Everything else DevHub draws is derived from them
 * in `tokens.css`, and they are mapped to it here, in one place, so that main
 * (which writes the palette into the page's HTML before the first paint) and
 * the page (which updates it when the theme changes) can never disagree about
 * what a palette means.
 */
import type { ThemeKind } from "./themes/theme.js";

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
 * The colours that mean one thing wherever they are drawn: DevHub's hues at the
 * theme's tone, readable on its ground (`model/themes/meaningColours.ts`).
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
  /** `--group-1` on. */
  readonly groups: readonly string[];
}

export interface ShellPalette extends MeaningColours {
  /** Which half of every `light-dark()` token in `tokens.css` applies. */
  readonly base: ThemeKind;
  /** The ground content is drawn on. */
  readonly surface: string;
  /** The frame: the Sidebar, the title band and the window's ground. */
  readonly chrome: string;
  /** Every ink and hairline is derived from it. */
  readonly ink: string;
  /**
   * The theme's link colour, opaque over the surface: focus rings, the
   * selected mark, links, and the fill of a primary button.
   */
  readonly accent: string;
  /** What is drawn on the accent. */
  readonly accentInk: string;
  /**
   * The four severities (`docs/design-language.md`), each read at 5.1:1 on the
   * surface, 4.5:1 on its own wash.
   */
  readonly error: string;
  readonly warning: string;
  readonly info: string;
  readonly hint: string;
  readonly code: Readonly<Record<CodeColor, string>>;
}

/**
 * They originate in a theme extension, which is not DevHub's code, and are
 * written into CSS text before the first paint. Anything that is not plainly a
 * colour is refused rather than escaped: there is no legitimate theme colour
 * this rejects, and no string this accepts can end a declaration.
 */
const COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\([0-9.,%\s/]+\))$/;

export function isPaletteColor(value: string): boolean {
  return COLOR.test(value);
}

/**
 * `shared`: an extension's frame is told them too. The tab groups' are numbered
 * (`paletteVariables`).
 */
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
 * The anchors and what means one thing, no more: `tokens.css` derives the rest
 * from them, because those relationships are the same on any material. That
 * also keeps Increase Contrast working: it adjusts the strengths in the one
 * place they are written, and a palette never overrides it.
 *
 * `color-scheme` decides which half of every remaining `light-dark()` token
 * applies, so a theme that only flips light to dark is already right after that
 * line alone.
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

const codeProperty = (name: CodeColor) => `--code-${name}` as const;

function codeVariables(
  palette: ShellPalette,
): ReadonlyArray<readonly [string, string]> {
  return CODE_COLORS.map(
    (name) => [codeProperty(name), palette.code[name]] as const,
  );
}

/**
 * Said on a page's root once a palette is on it: the window has no material to
 * show through the chrome, which the styles keyed on this paint instead.
 */
export const NO_MATERIAL = ["data-window-material", "none"] as const;

export function rootVariables(
  palette: ShellPalette,
): ReadonlyArray<readonly [string, string]> {
  return [...paletteVariables(palette), ...codeVariables(palette)];
}

/**
 * For a page that has not run any script yet: main puts it in the page's
 * `<head>` as it serves it, so the window comes up in the theme it quit in
 * instead of flashing a default.
 */
export function paletteStyleSheet(palette: ShellPalette): string {
  return rootRule(rootVariables(palette));
}

/**
 * What an extension's web frame is told, of all that is set on a page's root
 * (`shell/appearance.ts`): the public tokens of the UI parts
 * (`frameParts/names.ts`).
 */
export const APPEARANCE_PROPERTIES: readonly string[] = [
  ...Object.keys(ROLE_PROPERTIES.shared),
  ...CODE_COLORS.map(codeProperty),
  "--font-mono",
  "--code-size",
  "--leading-code",
];

/**
 * As an extension's web frame has them: `--dh-*`, the names of the UI parts'
 * tokens. The others are left out.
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

export function rootRule(
  variables: readonly (readonly [string, string])[],
): string {
  const declarations = variables
    .map(([name, value]) => `${name}: ${value};`)
    .join("\n  ");
  return `:root {\n  ${declarations}\n}`;
}
