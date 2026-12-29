/**
 * The colours a diagram is drawn in: DevHub's own tokens, as the page has
 * resolved them right now.
 *
 * A diagram is an image, and an image does not inherit a colour or resolve a
 * `var()`: whatever it is drawn in has to be written into it. So the tokens
 * that matter are read off the document — which is where a Workbench's colour
 * theme has put them (`tokens.css`, `applyPalette`) — and turned into plain
 * hex, which is what Mermaid's theme takes. A theme change, or the system
 * appearance flipping under a page with no theme, is a new key, and every
 * diagram on screen is drawn again in the new colours.
 */

import { MEANING_COLOURS } from "../../model/themes/meaningColours";
import type { ThemeKind } from "../../model/themes/theme";
import { useMemo, useSyncExternalStore } from "react";
import {
  hexOf,
  over,
  parseCssColor,
  type Rgba,
} from "../../model/themes/color";
import { documentColorScheme, observeColorScheme } from "../appearance";

export interface DiagramTheme {
  readonly scheme: ThemeKind;
  /** What a diagram is drawn on. */
  readonly background: string;
  readonly ink: string;
  readonly secondary: string;
  readonly line: string;
  readonly lineStrong: string;
  readonly wash: string;
  readonly sunken: string;
  readonly accent: string;
  readonly accentInk: string;
  /** What a note is tinted with. */
  readonly note: string;
  readonly fontFamily: string;
}

/** The token of `tokens.css` each is. */
export const DIAGRAM_TOKENS = {
  background: "--surface",
  ink: "--primary",
  secondary: "--secondary",
  line: "--line",
  lineStrong: "--line-strong",
  wash: "--wash",
  sunken: "--sunken",
  accent: "--accent",
  accentInk: "--accent-ink",
  note: "--status-working",
} as const;

/**
 * The theme as the page resolves it now. Each token is read as the computed
 * `color` of a probe in the document, so `light-dark()` and `color-mix()` are
 * the page's to resolve. In a page without the stylesheet (a test) no token
 * comes back as a colour, and a diagram has the copied one's.
 */
export function resolveDiagramTheme(view: Window = window): DiagramTheme {
  const scheme = documentColorScheme(view);
  const document = view.document;
  const probe = document.createElement("span");
  probe.style.display = "none";
  (document.body ?? document.documentElement).append(probe);
  try {
    const read = (token: string): Rgba | undefined => {
      probe.style.color = "";
      probe.style.color = `var(${token})`;
      return parseCssColor(view.getComputedStyle(probe).color);
    };
    const background =
      read(DIAGRAM_TOKENS.background) ?? parseCssColor(COPY_THEME.background)!;
    const opaque = { ...background, a: 1 };
    const entries = Object.entries(DIAGRAM_TOKENS).map(([key, token]) => {
      const name = key as keyof typeof DIAGRAM_TOKENS;
      const value = name === "background" ? opaque : read(token);
      return [
        name,
        value ? hexOf(over(value, opaque)) : COPY_THEME[name],
      ] as const;
    });
    const fontFamily =
      view.getComputedStyle(document.documentElement).fontFamily ||
      COPY_THEME.fontFamily;
    return {
      scheme,
      fontFamily,
      ...(Object.fromEntries(entries) as Record<
        keyof typeof DIAGRAM_TOKENS,
        string
      >),
    };
  } finally {
    probe.remove();
  }
}

/**
 * The palette a copied diagram is drawn in, whatever the screen's theme:
 * dark ink and soft fills that read on the white or near-white page of a
 * document or a slide it is pasted into, and on nothing at all — a
 * transparent PNG is pasted onto whatever ground the document has, which is
 * almost always light.
 */
export const COPY_THEME: DiagramTheme = {
  scheme: "light",
  background: "#ffffff",
  ink: "#1f1f1f",
  secondary: "#555555",
  line: "#d4d4d4",
  lineStrong: "#9a9a9a",
  wash: "#f3f3f3",
  sunken: "#e9e9e9",
  accent: "#3d6a8a",
  accentInk: "#ffffff",
  note: MEANING_COLOURS.working[0],
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif',
};

/**
 * What the theme is right now, as a string that changes exactly when it can
 * have: the scheme, and the inline palette a Workbench's theme writes on the
 * root.
 */
function themeKey(): string {
  return `${documentColorScheme()}|${document.documentElement.getAttribute("style") ?? ""}`;
}

/** The diagram theme, followed: a new one whenever the page's theme changes. */
export function useDiagramTheme(): DiagramTheme {
  const key = useSyncExternalStore(
    (changed) => observeColorScheme(changed),
    themeKey,
    () => "light|",
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key is the theme
  return useMemo(() => resolveDiagramTheme(), [key]);
}
