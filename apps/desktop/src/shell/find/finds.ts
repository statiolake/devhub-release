/**
 * The finds of the pages drawn now, and the one the keys are for
 * (`KeyedParts`). Main is told whether that page can be searched and whether
 * its bar is open, or by which keys of its own it finds
 * (`WINDOW_CALLS.findHere`): a key of the finding that has nothing to do here
 * is the page's own.
 */

import type { FindAct, FindHere } from "../../ipc/window";
import { platformChord } from "../../model/keyPress";
import { KeyedParts } from "../window/keyedPart";

/** A page that can be searched, while it is shown. */
export interface PageFind {
  readonly element: () => HTMLElement | null;
  /** Its bar is open; or it has none and finds itself, by these keys. */
  readonly open: boolean | Exclude<FindHere, string>;
  readonly act: (act: FindAct) => void;
}

const finds = new KeyedParts<PageFind, FindHere>((here) => {
  if (here === undefined) return "none";
  if (typeof here.open === "object") return here.open;
  return here.open ? "open" : "closed";
});

/** Make a page's find known while it is shown; answers its unregistering. */
export function registerFind(find: PageFind): () => void {
  return finds.register(find);
}

/** Run one of the find commands on the page with the keyboard. */
export function runFind(act: FindAct): void {
  finds.here()?.act(act);
}

/** Hear main's find commands, and tell it what is here. Once, for the document. */
export function installFinds(bridge: {
  onFindInPage(listener: (act: FindAct) => void): () => void;
  findHere(here: FindHere): void;
}): () => void {
  const offHere = finds.install((now) => {
    bridge.findHere(now);
  });
  const off = bridge.onFindInPage(runFind);
  return () => {
    off();
    offHere();
  };
}

/**
 * The keys of the finding on a page main does not see (the phone's, in a
 * browser with a keyboard): a browser's own for it, over the browser's.
 */
export function installFindKeys(document: Document): () => void {
  const heard = (event: KeyboardEvent): void => {
    const find = finds.here();
    if (find === undefined || event.altKey) return;
    const opens = platformChord(event, "f");
    const steps =
      event.key === "F3" &&
      find.open === true &&
      !event.metaKey &&
      !event.ctrlKey;
    if (!opens && !steps) return;
    event.preventDefault();
    event.stopPropagation();
    find.act(opens ? "open" : event.shiftKey ? "previous" : "next");
  };
  document.addEventListener("keydown", heard, true);
  return () => {
    document.removeEventListener("keydown", heard, true);
  };
}
