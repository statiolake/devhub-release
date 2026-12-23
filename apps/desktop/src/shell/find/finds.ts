/**
 * The finds of the pages drawn now, and which of them the keys are for: the
 * one in the region the keyboard is placed on, or was before a sheet opened
 * over it (`keyboardPage`, `window/keyboard.ts`), a
 * browser pane's while its page has the keys too. Main is told whether that
 * page can be searched and whether its bar is open, or by which keys of its
 * own it finds (`WINDOW_CALLS.findHere`):
 * a key of the finding that has nothing to do here is the page's own.
 */

import type { FindAct, FindHere } from "../../ipc/window";
import { hostPlatform } from "../../model/keyNotation";
import { onKeyboardPage, keyboardPage } from "../window/keyboard";

/** A page that can be searched, while it is shown. */
export interface PageFind {
  readonly element: () => HTMLElement | null;
  /** Its bar is open; or it has none and finds itself, by these keys. */
  readonly open: boolean | Exclude<FindHere, string>;
  readonly act: (act: FindAct) => void;
}

const finds = new Set<PageFind>();
/** The keyboard is placed by main (`installFinds`); else it is the page's shown last. */
let placed = false;
let told: FindHere = "none";
let tell: (here: FindHere) => void = () => undefined;

/** The find of the page with the keyboard. */
function here(): PageFind | undefined {
  const shown = [...finds].reverse();
  if (!placed) return shown[0];
  const region = keyboardPage();
  return shown.find((one) => region?.contains(one.element()) === true);
}

/** The finds, their bars or the keyboard's place changed: main is told what is here now. */
function findsMoved(): void {
  const find = here();
  const now =
    find === undefined
      ? "none"
      : typeof find.open === "object"
        ? find.open
        : find.open
          ? "open"
          : "closed";
  if (now === told) return;
  told = now;
  tell(now);
}

/** Make a page's find known while it is shown; answers its unregistering. */
export function registerFind(find: PageFind): () => void {
  finds.add(find);
  findsMoved();
  return () => {
    finds.delete(find);
    // The same page's next registration comes in the same commit.
    queueMicrotask(findsMoved);
  };
}

/** Run one of the find commands on the page with the keyboard. */
export function runFind(act: FindAct): void {
  here()?.act(act);
}

/** Hear main's find commands, and tell it what is here. Once, for the document. */
export function installFinds(bridge: {
  onFindInPage(listener: (act: FindAct) => void): () => void;
  findHere(here: FindHere): void;
}): () => void {
  tell = (now) => {
    bridge.findHere(now);
  };
  placed = true;
  // A document started over says it anew.
  tell(told);
  findsMoved();
  const offPage = onKeyboardPage(findsMoved);
  const off = bridge.onFindInPage(runFind);
  return () => {
    off();
    offPage();
    tell = () => undefined;
    told = "none";
    placed = false;
  };
}

/**
 * The keys of the finding on a page main does not see (the phone's, in a
 * browser with a keyboard): a browser's own for it, over the browser's.
 */
export function installFindKeys(document: Document): () => void {
  // Control+F moves a character on a Mac.
  const mac = hostPlatform() === "mac";
  const heard = (event: KeyboardEvent): void => {
    const find = here();
    if (find === undefined || event.altKey) return;
    const opens =
      event.key.toLowerCase() === "f" &&
      (event.metaKey ? !event.ctrlKey : event.ctrlKey && !mac) &&
      !event.shiftKey;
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
