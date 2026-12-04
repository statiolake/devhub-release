/**
 * Whether a popup is open on this page, told to the window that stacks it.
 *
 * A popup — a node's popover on the Orchestrator's board, a menu, a picker's
 * list, a picture opened large — is drawn in its own page, and a page is one
 * `WebContentsView` among the window's children. No z-index inside the page
 * can lift it over another view: the Orchestrator's Terminal tab lays a
 * Workspace's terminal page over the board's body, and a GUI orchestrator's
 * conversation is a view laid right of the board, so a popover dropping from
 * the board's header opened under the terminal. The window's stacking can
 * lift it (`LayoutState.popups` in `main/shell/windowLayout.ts`): while a
 * popup is open on a page, main stacks that page's view over every other
 * view of the content, under the floating Sidebar and the layers.
 *
 * The one rule, for every popup on every page: a popup is the top of the
 * content while it is open. The one thing over it is compact mode's floating
 * Sidebar, which the person summoned over the content: the popup stays open
 * under the card, where it was, and is seen again as the card folds away
 * (`docs/rendering-layers.md`, "One stacking order"). A popup does not choose whether it is lifted;
 * it says it is open (`usePopup`), and the page says so to main
 * (`reportPopups`) when the first one opens and when the last one closes.
 *
 * A lifted view is over the views it shares its rectangle with, so the page
 * draws nothing where they are laid while it is lifted: every element marked
 * `data-laid-over` is hidden while a popup is open (`popupOpenAttribute` on
 * the page's root, `agentsPage.css`).
 */

import { useEffect } from "react";

type Listener = (open: boolean) => void;

/** How many popups are open on this page. */
let open = 0;
const listeners = new Set<Listener>();

function told(now: boolean): void {
  for (const listener of listeners) listener(now);
}

/**
 * A popup opened; returns the way to say it closed. Saying it twice is
 * saying it once: a popup closed is closed.
 */
export function popupOpened(): () => void {
  open += 1;
  if (open === 1) told(true);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    open -= 1;
    if (open === 0) told(false);
  };
}

/** Whether a popup is open on this page. */
export function popupOpen(): boolean {
  return open > 0;
}

/**
 * Watch whether a popup is open on this page: told now if one is, then on
 * every change. Returns the way to stop.
 */
export function watchPopups(listener: Listener): () => void {
  listeners.add(listener);
  if (open > 0) listener(true);
  return () => {
    listeners.delete(listener);
  };
}

/** The popup this component draws is open for as long as it is mounted. */
export function usePopup(): void {
  useEffect(() => popupOpened(), []);
}

/**
 * The same, as an element: put inside a popup drawn conditionally, where a
 * hook cannot go. Draws nothing.
 */
export function PopupOpen(): null {
  usePopup();
  return null;
}

/** The attribute on the page's root while a popup is open on it. */
export const popupOpenAttribute = "data-popup-open";

/**
 * Tell main whether a popup is open on this page, and mark the page's root
 * while one is (`popupOpenAttribute`). Installed once, where a page that
 * draws popups starts.
 *
 * A failure to say it is not caught here: main not hearing it is a popup
 * drawn under another view, which nothing on this page can put right, so it
 * goes to the page's root failure handler (`installRootFailureHandler`).
 */
export function reportPopups(
  bridge: { readonly popupOpen: (open: boolean) => Promise<void> },
  root: HTMLElement,
): () => void {
  return watchPopups((now) => {
    root.toggleAttribute(popupOpenAttribute, now);
    void bridge.popupOpen(now);
  });
}
