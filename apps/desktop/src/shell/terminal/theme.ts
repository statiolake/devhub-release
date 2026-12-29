/** A terminal's look: its palette by the scheme, its fonts and its margin. */

import type {
  AppAppearanceWire,
  TerminalPaletteWire,
} from "../../ipc/appShell";
import { APPEARANCE } from "../../model/configTables/appearance";

/** The part of the App Shell's appearance a terminal surface reads. */
export type TerminalAppearance = Omit<
  AppAppearanceWire,
  "titleBar" | "terminalZoom"
>;

/**
 * The families appended behind whatever the viewer chose.
 *
 * A family name that resolves to nothing does not fall back to a monospace
 * face — it falls back to the *default* font, which on a Japanese system is a
 * proportional CJK face whose advance widths make a terminal's columns visibly
 * uneven. Ending the stack in the monospace generic makes that impossible.
 */
const FALLBACK_FAMILIES = [
  "ui-monospace",
  "SFMono-Regular",
  "SF Mono",
  "Menlo",
  "monospace",
];

/** CSS generics must not be quoted, or they are read as family names. */
const GENERIC_FAMILIES = new Set([
  "monospace",
  "ui-monospace",
  "serif",
  "sans-serif",
  "system-ui",
  "cursive",
  "fantasy",
]);

/** An entry of a CSS list: up to a comma that stands in no quotes. */
const LIST_ENTRY = /(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^,])+/gu;

/**
 * One entry of a configured list, as a bare family name.
 *
 * The value is a CSS `font-family` value, and in CSS a name may be written
 * quoted — `'Cascadia Code NF'` and `"Cascadia Code NF"` both name the family
 * `Cascadia Code NF`. The quotes are syntax, not part of the name, so they come
 * off here. Carrying them through is not a cosmetic slip: a family called
 * `'Cascadia Code NF'`, apostrophes included, matches no installed font, so the
 * whole stack silently resolves to its last generic and the viewer's chosen
 * font never appears.
 */
function bareFamily(part: string): string {
  const trimmed = part.trim();
  const quote = trimmed[0];
  if (
    trimmed.length >= 2 &&
    (quote === '"' || quote === "'") &&
    trimmed.endsWith(quote)
  ) {
    return trimmed.slice(1, -1).replaceAll(/\\(.)/gu, "$1").trim();
  }
  return trimmed;
}

/**
 * One bare family name, written the way CSS wants it back.
 *
 * An identifier goes unquoted, everything else is quoted, and a generic is
 * never quoted or it would be read as the name of a font.
 */
function quoted(name: string): string {
  if (GENERIC_FAMILIES.has(name)) return name;
  return /^[A-Za-z_-][\w-]*$/u.test(name)
    ? name
    : `"${name.replaceAll("\\", "").replaceAll('"', "")}"`;
}

/**
 * The chosen families first, then the fallbacks they do not already name.
 * Accepts a comma-separated list, quoted or not, so a viewer can spell out
 * their own stack exactly as they would in CSS.
 */
export function terminalFontStack(family: string | undefined): string {
  const chosen = [...(family ?? "").matchAll(LIST_ENTRY)]
    .map(([entry]) => bareFamily(entry))
    .filter((part) => part.length > 0);
  const seen = new Set(chosen.map((part) => part.toLowerCase()));
  return [
    ...chosen,
    ...FALLBACK_FAMILIES.filter((part) => !seen.has(part.toLowerCase())),
  ]
    .map(quoted)
    .join(", ");
}

/** The palette for the scheme the page is in; `useColorScheme` says which. */
export function activePalette(
  appearance: TerminalAppearance | undefined,
  dark: boolean,
): TerminalPaletteWire | undefined {
  const theme = appearance?.terminalTheme;
  if (!theme) return undefined;
  return dark ? theme.dark : theme.light;
}

/**
 * The custom properties the pane needs to paint itself.
 *
 * Built here rather than inline so a missing projection cannot produce an
 * invalid declaration. `--terminal-margin: undefinedpx` is *not* an unset
 * property: `var()` will not fall back to its default for it, and the padding
 * silently computes to zero instead.
 *
 * `--terminal-background` is the same colour `--content` carries around the
 * pane: both are this palette's background, and the palette is chosen once,
 * from the page's scheme, for both. That is what makes the panes look like
 * they fill the viewport instead of sitting on a differently-coloured mat.
 */
export function terminalSurfaceStyle(
  palette: TerminalPaletteWire | undefined,
  margin: number | undefined,
): Record<string, string> {
  const size = Number.isFinite(margin)
    ? Math.max(0, Number(margin))
    : APPEARANCE.keys.terminal_margin.default;
  return {
    "--terminal-margin": `${size}px`,
    ...(palette ? { "--terminal-background": palette.background } : {}),
  };
}
