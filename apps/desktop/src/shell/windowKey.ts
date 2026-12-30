import type { Bridge } from "../ipc/calls";
import type { WINDOW_KEY_CALLS } from "../ipc/page";
import { pageBridge } from "./bridge";

/**
 * Keeps `data-window-not-key` on the document's root while the page's window is
 * not the key one (`docs/window-and-pages.md`). A phone's page has no window
 * and never has it.
 */
export function installWindowKey(document: Document): () => void {
  return pageBridge<Bridge<typeof WINDOW_KEY_CALLS>>("current").onWindowKey(
    (key) => {
      document.documentElement.toggleAttribute("data-window-not-key", !key);
    },
  );
}
