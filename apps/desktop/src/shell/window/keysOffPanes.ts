/**
 * Whether something over the panes holds the keys: a picker's sheet, a
 * dialog, the chord help, the command line. Said once, on the document's
 * root (`data-keys-off-panes`), by each such layer while it stands, so the
 * stylesheet reads one attribute rather than asking `:has()` of the whole
 * document at every change of it (`pane/panePage.css`: no pane shows the
 * focus edge while the keys are not in a pane).
 */

import { useLayoutEffect } from "react";

let standing = 0;

function say(): void {
  const root = document.documentElement;
  if (standing > 0) root.dataset["keysOffPanes"] = "";
  else delete root.dataset["keysOffPanes"];
}

/** While mounted and `on`, the keys are off the panes. */
export function useKeysOffPanes(on = true): void {
  useLayoutEffect(() => {
    if (!on) return;
    standing += 1;
    if (standing === 1) say();
    return () => {
      standing -= 1;
      if (standing === 0) say();
    };
  }, [on]);
}
