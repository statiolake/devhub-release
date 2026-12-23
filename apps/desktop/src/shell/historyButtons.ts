/**
 * The mouse's side buttons, on DevHub's own pages: Back and Forward.
 *
 * On macOS a mouse's fourth and fifth buttons reach Chromium as ordinary
 * mouse events with `button` 3 and 4 — Electron's `app-command` is a Windows
 * and Linux event and never fires here — so the page the pointer is over is
 * the only thing that hears them. Over a browser tab they are the tab's
 * (`main/browser/workspaceBrowser.ts`); over DevHub's own pages it is this,
 * and main is told what the pointer was over and says whose history that is
 * (`KeyboardPlace.history`).
 *
 * Answered on `mouseup`, which is where Chromium itself would act on them,
 * and the default is cancelled on `mousedown` and `mouseup` both: left alone,
 * Chromium takes the buttons as the *page's* Back and Forward and would
 * navigate this single-page view away from its own document.
 */
import type { NavigationDirection } from "../model/navigationHistory";

/** `MouseEvent.button` for the side buttons. */
const BACK_BUTTON = 3;
const FORWARD_BUTTON = 4;

/** What this mouse button means, or nothing. */
export function historyDirectionOfButton(
  button: number,
): NavigationDirection | undefined {
  if (button === BACK_BUTTON) return "back";
  if (button === FORWARD_BUTTON) return "forward";
  return undefined;
}

/**
 * Answer the side buttons on this document. Returns a function that removes
 * the listeners again.
 */
export function installHistoryButtons(
  target: Document,
  navigate: (direction: NavigationDirection, over: Element) => void,
): () => void {
  const onDown = (event: MouseEvent) => {
    if (historyDirectionOfButton(event.button) === undefined) return;
    event.preventDefault();
  };
  const onUp = (event: MouseEvent) => {
    const direction = historyDirectionOfButton(event.button);
    if (direction === undefined) return;
    event.preventDefault();
    navigate(
      direction,
      event.target instanceof Element ? event.target : target.documentElement,
    );
  };
  target.addEventListener("mousedown", onDown);
  target.addEventListener("mouseup", onUp);
  return () => {
    target.removeEventListener("mousedown", onDown);
    target.removeEventListener("mouseup", onUp);
  };
}
