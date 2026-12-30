/**
 * The page's half of "the shell wears the Workbench's theme": what follows a
 * change of theme. The page is served with the palette already in its `<head>`
 * (`main/shell/shellPageProtocol.ts`), so nothing here runs before anything is
 * visible.
 *
 * It sets the variables the served stylesheet sets, as inline properties on the
 * root element: inline wins over the stylesheet, so it is always the newer one
 * that shows.
 */

import { monospaceFontOf } from "../model/fontFamily";
import { APPEARANCE } from "../model/configTables/appearance";
import { screenDensity } from "./cssZoom";
import type { MonospaceFont } from "../model/fontFamily";
import type { ThemeKind } from "../model/themes/theme";
import { useSyncExternalStore } from "react";
import {
  NO_MATERIAL,
  rootVariables,
  type ShellPalette,
} from "../model/palette";
import type { Bridge } from "../ipc/calls";
import type { PAGE_CALLS } from "../ipc/page";
import type { APPEARANCE_CALLS, AppAppearanceWire } from "../ipc/appShell";
import { pageBridge } from "./bridge";
import { terminalFontStack } from "./terminal/theme";
import { terminalCellFont } from "./grid/cellFont";
import { measureFont } from "./grid/painter";

export const DARK = "(prefers-color-scheme: dark)";

export function applyPalette(
  root: HTMLElement,
  palette: ShellPalette | undefined,
): void {
  if (!palette) return;
  // The new colours land in one frame, everywhere. An element with a colour
  // transition (the composer, a button) otherwise eased from the old theme
  // while the ground under it had already changed — a white box on a dark pane
  // for a fifth of a second. So nothing eases until the frame after
  // (`data-recoloring`, `tokens.css`).
  root.dataset.recoloring = "";
  root.setAttribute(...NO_MATERIAL);
  for (const [name, value] of rootVariables(palette)) {
    root.style.setProperty(name, value);
  }
  void root.ownerDocument.body?.offsetHeight;
  const view = root.ownerDocument.defaultView;
  if (view && typeof view.requestAnimationFrame === "function") {
    view.requestAnimationFrame(() => {
      delete root.dataset.recoloring;
    });
  } else {
    delete root.dataset.recoloring;
  }
}

export function installPalette(document: Document): () => void {
  return pageBridge<Bridge<typeof PAGE_CALLS>>("current").onTheme((palette) => {
    applyPalette(document.documentElement, palette);
  });
}

/**
 * The one monospace family of every DevHub page: the terminal's.
 *
 * There is no second setting. Code in a conversation, a diff, a command's
 * output, an id in a failure — all of it is what a terminal would have shown,
 * so it is set in the face `[appearance] terminal_font_family` chose, through
 * the stack a terminal draws with (`terminalFontStack`).
 */
export function applyMonoFont(root: HTMLElement, family: string): void {
  root.style.setProperty("--font-mono", terminalFontStack(family));
}

/**
 * The one line height of DevHub's monospace text: the terminal's row and the
 * Editor's (`terminal_line_height`, `fontOptions` in
 * `editor/monaco/options.ts`), as a multiple of the font's size, for code set
 * at any size in a page — a conversation's code blocks, file previews, diffs
 * and command output. The row is measured as the terminal measures it
 * (`measureFont`: the font's line box times the setting, on whole device
 * pixels) at the terminal's size, and the ratio carries it to the smaller sizes
 * a conversation sets code in. `--code-size` is the size itself, for code drawn
 * as large as the Editor draws it (an extension's web frame).
 */
export function applyMonoLeading(root: HTMLElement, font: MonospaceFont): void {
  const row = measureFont(terminalCellFont(font), screenDensity());
  root.style.setProperty("--code-size", `${String(font.size)}px`);
  root.style.setProperty(
    "--leading-code",
    String(Math.round((row.height / font.size) * 1000) / 1000),
  );
}

export function installMonoFont(document: Document): () => void {
  const bridge = pageBridge<Bridge<typeof APPEARANCE_CALLS>>("current");
  return bridge.onAppearance((appearance) => {
    applyMonoFont(document.documentElement, appearance.terminalFontFamily);
    applyMonoLeading(document.documentElement, monospaceFontOf(appearance));
  });
}

/**
 * The scheme the page is in right now, read off the document: more than one
 * thing needs it and a disagreement between them is *visible*, since the
 * content area's ground and the xterm palette painted on it are two colours
 * that have to be the same one. `light dark` means no theme has spoken yet, so
 * the system decides.
 */
export function documentColorScheme(view: Window = window): ThemeKind {
  const declared = view
    .getComputedStyle(view.document.documentElement)
    .colorScheme?.trim();
  if (declared === "light" || declared === "dark") return declared;
  return view.matchMedia?.(DARK).matches ? "dark" : "light";
}

/**
 * Tell me when that answer can have changed. A theme arrives as inline
 * properties on the root (`applyPalette`), so its `style` attribute changing is
 * the signal.
 */
export function observeColorScheme(
  changed: () => void,
  view: Window & typeof globalThis = window,
): () => void {
  const query = view.matchMedia?.(DARK);
  query?.addEventListener("change", changed);
  const observer = new view.MutationObserver(changed);
  observer.observe(view.document.documentElement, {
    attributes: true,
    attributeFilter: ["style"],
  });
  return () => {
    query?.removeEventListener("change", changed);
    observer.disconnect();
  };
}

export function useColorScheme(): ThemeKind {
  return useSyncExternalStore(
    observeColorScheme,
    () => documentColorScheme(),
    () => "light",
  );
}

export function titleBarShown({
  appearance,
}: {
  readonly appearance?: Pick<AppAppearanceWire, "titleBar"> | undefined;
}): AppAppearanceWire["titleBar"] {
  return appearance?.titleBar ?? APPEARANCE.keys.title_bar.default;
}
