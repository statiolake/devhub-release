/**
 * The page's half of "the shell wears the Workbench's theme".
 *
 * The other half is in main: the page arrives with the palette already in its
 * `<head>`, so the first frame is the right colour and nothing here runs before
 * anything is visible. This is only what happens *afterwards* — a workbench
 * changed theme and the chrome around it has to follow.
 *
 * It sets the same variables the served stylesheet sets, from the same mapping,
 * as inline properties on the root element: inline wins over the stylesheet, so
 * there is one rule for which of the two is showing and it is always the newer
 * one. Nothing here decides what a colour means; `paletteVariables` does, once,
 * for both sides.
 */

import { useSyncExternalStore } from "react";
import {
  paletteVariables,
  type ShellPalette,
  type ShellPaletteBase,
} from "../ipc/palette";
import type { AppearanceBridge, PageBridge } from "../ipc/contract";
import type { AppAppearance } from "../ipc/appShell";
import { pageBridge } from "./bridge";
import { terminalFontStack } from "./terminal/theme";
import { measureFont } from "./grid/painter";

export function applyPalette(
  root: HTMLElement,
  palette: ShellPalette | undefined,
): void {
  if (!palette) return;
  // The new colours land in one frame, everywhere. An element with a colour
  // transition (the composer, a button) otherwise eased from the old theme
  // while the ground under it had already changed — a white box on a dark
  // pane for a fifth of a second. So transitions are off while the
  // variables change and the page is styled with them (`data-recoloring`,
  // `tokens.css`), and back on the frame after, when nothing differs.
  root.dataset.recoloring = "";
  // A theme means the window has no material to show through the chrome; the
  // rules keyed on this in `tokens.css` and `shell.css` paint it instead.
  root.dataset.windowMaterial = "none";
  for (const [name, value] of paletteVariables(palette)) {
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

/**
 * Follow the Workbench's theme for as long as this page is open.
 *
 * Installed outside React, beside the failure handler and the selection guard,
 * because the palette is a fact about the document rather than about any
 * component — and because every page the shell bundle serves needs it, not
 * only the one with a Sidebar in it.
 */
export function installPalette(document: Document): () => void {
  return pageBridge<PageBridge>("current").onTheme((palette) => {
    applyPalette(document.documentElement, palette);
  });
}

/**
 * The one monospace family of every DevHub page: the terminal's.
 *
 * There is no second setting. Code in a conversation, a diff, a command's
 * output, an id in a failure — all of it is what a terminal would have shown,
 * so it is set in the face `[appearance] terminal_font_family` chose, through
 * the same stack xterm draws with (`terminalFontStack`: the chosen families
 * first, then monospace fallbacks). Every stylesheet reads `--font-mono`, and
 * `tokens.css` declares it as that stack at the default until a page is told.
 */
export function applyMonoFont(root: HTMLElement, family: string): void {
  root.style.setProperty("--font-mono", terminalFontStack(family));
}

/**
 * The one line height of DevHub's monospace text: the terminal's row and the
 * Editor's (`terminal_line_height`, `fontOptions` in `editor/monaco/options.ts`),
 * as a multiple of the font's size, for code set at any size in a page — a
 * conversation's code blocks, file previews, diffs and command output. The
 * row is measured as the terminal measures it (`measureFont`: the font's line
 * box times the setting, on whole device pixels) at the terminal's size, and
 * the ratio carries it to the smaller sizes a conversation sets code in.
 * `tokens.css` declares `--leading-code` as the line box alone (`normal`,
 * the default setting) until a page is told.
 */
export function applyMonoLeading(
  root: HTMLElement,
  font: {
    readonly family: string;
    readonly size: number;
    readonly lineHeight: number;
  },
): void {
  const row = measureFont(
    {
      family: terminalFontStack(font.family),
      size: font.size,
      lineHeight: font.lineHeight,
    },
    root.ownerDocument.defaultView?.devicePixelRatio || 1,
  );
  root.style.setProperty(
    "--leading-code",
    String(Math.round((row.height / font.size) * 1000) / 1000),
  );
}

/**
 * Keep `--font-mono` on the terminal's family, and `--leading-code` on its
 * line height (`applyMonoLeading`), for as long as this page is open, a
 * change in `settings.toml` included.
 *
 * Installed outside React beside `installPalette`, for the same reason: the
 * family is a fact about the document, and every page with the appearance
 * sets its monospace text from it. An answer older than one already applied
 * is dropped, the way the document's Model drops it (`model/documentModel.ts`). A read that fails is not
 * caught: it reaches the page's root failure handler as a rejection.
 */
export function installMonoFont(document: Document): () => void {
  const bridge = pageBridge<AppearanceBridge>("current");
  let lastSequence = -1;
  const apply = (appearance: AppAppearance) => {
    if (appearance.sequence < lastSequence) return;
    lastSequence = appearance.sequence;
    applyMonoFont(document.documentElement, appearance.terminalFontFamily);
    applyMonoLeading(document.documentElement, {
      family: appearance.terminalFontFamily,
      size: appearance.terminalFontSize,
      lineHeight: appearance.terminalLineHeight,
    });
  };
  const dispose = bridge.onAppearance(apply);
  void bridge.getAppearance().then(apply);
  return dispose;
}

/** Which half of every two-valued appearance in the page applies. */
export type ColorScheme = ShellPaletteBase;

/**
 * The scheme the page is in right now: the theme's, or the system's until a
 * theme has said otherwise.
 *
 * There is one answer and it is read off the document, because more than one
 * thing needs it and a disagreement between them is *visible*: the content
 * area's ground and the xterm palette painted on it are two colours that have
 * to be the same one. `color-scheme` on the root is the record — main writes
 * it from the palette before the first paint and `applyPalette` writes it on
 * every theme change afterwards — so reading it back cannot drift from what
 * the tokens actually resolved to. `light dark` is the untouched fallback and
 * means no theme has spoken yet, so the system decides.
 */
export function documentColorScheme(view: Window = window): ColorScheme {
  const declared = view
    .getComputedStyle(view.document.documentElement)
    .colorScheme?.trim();
  if (declared === "light" || declared === "dark") return declared;
  return view.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

/**
 * Tell me when that answer can have changed.
 *
 * Two events can move it and both are watched here rather than in whoever
 * happens to be asking: a theme arrives — which `applyPalette` records as
 * inline properties on the root, so the root's `style` attribute mutating is
 * exactly the signal — or the viewer flips the system appearance under a page
 * that has no theme yet.
 */
export function observeColorScheme(
  changed: () => void,
  view: Window & typeof globalThis = window,
): () => void {
  const query = view.matchMedia?.("(prefers-color-scheme: dark)");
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

export function useColorScheme(): ColorScheme {
  return useSyncExternalStore(
    observeColorScheme,
    () => documentColorScheme(),
    () => "light",
  );
}
