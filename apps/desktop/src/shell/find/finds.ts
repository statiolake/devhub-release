/**
 * The finds of the pages drawn now, and the one the keys are for
 * (`KeyedParts`), which main is told of (`WINDOW_CALLS.findHere`).
 */

import type { ShellBridge } from "../../ipc/contract";
import type { FindAct, FindHere } from "../../ipc/window";
import { isChord, platformChord } from "../../model/keyPress";
import type { KeyInput } from "../../model/vimKeys";
import { KeyedParts } from "../window/keyedPart";

export interface PageFind {
  readonly element: () => HTMLElement | null;
  /** Its bar is open; or it has none and finds itself, by these keys. */
  readonly open: boolean | Exclude<FindHere, string>;
  readonly act: (act: FindAct) => void;
}

/** Which way F3 steps through what was found; undefined: it is not that. */
export function findStep(
  event: Pick<KeyInput, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): 1 | -1 | undefined {
  if (event.key !== "F3" || isChord(event)) return undefined;
  return event.shiftKey ? -1 : 1;
}

const finds = new KeyedParts<PageFind, FindHere>((here) => {
  if (here === undefined) return "none";
  if (typeof here.open === "object") return here.open;
  return here.open ? "open" : "closed";
});

export function registerFind(find: PageFind): () => void {
  return finds.register(find);
}

export function runFind(act: FindAct): void {
  finds.here()?.act(act);
}

/** Once, for the document. */
export function installFinds(
  bridge: Pick<ShellBridge, "onFindInPage" | "findHere">,
): () => void {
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
    if (find === undefined) return;
    const opens = platformChord(event, "f");
    const by = find.open === true ? findStep(event) : undefined;
    if (!opens && by === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    find.act(opens ? "open" : by === -1 ? "previous" : "next");
  };
  document.addEventListener("keydown", heard, true);
  return () => {
    document.removeEventListener("keydown", heard, true);
  };
}
