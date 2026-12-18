/**
 * Where the one command line is (`docs/keybindings.md` "Where it is typed"):
 * one layer of the window's document, at the top of the window where its
 * sheets drop, in the float layer (`shell/window/floats.ts`) with all it
 * draws out of its box (its completion menu, the menu's details, its
 * hovers), whatever opened the line — the Editor's `:` `/` `?`, a code
 * view's `/` `?`, `<D-q>:` anywhere. Every line is drawn into it
 * (`CommandLine.tsx`), so there is no second place and no second look.
 *
 * And what `<D-q>:` opens a line in: what has the keys. An Editor (its
 * page and its windows' frames, wherever their places are) registers how a
 * line is opened in it (`registerLineOpener`): the
 * line opens there as `:` opens it, so `<D-q>:` and `:` are one key there.
 * Anywhere else the line is the document's (`setDocumentLine`), with no
 * Editor to run in.
 */

import { flushSync } from "react-dom";
import { floatLayer } from "../../shell/window/floats";

const LAYER = "devhub-command-line-layer";

/** The layer every command line is drawn in: one per document, in its float layer, made when first asked for. */
export function lineLayer(doc: Document): HTMLElement {
  const there = doc.querySelector<HTMLElement>(`.${LAYER}`);
  if (there !== null) return there;
  const layer = doc.createElement("div");
  layer.className = LAYER;
  floatLayer(doc).append(layer);
  return layer;
}

/** Whether a command line is drawn in `doc` now. */
export function lineDrawn(doc: Document): boolean {
  return doc.querySelector(`.${LAYER} > *`) !== null;
}

/** Whether a command line holds `element` (its field, its menu). */
export function inCommandLine(element: Element | null): boolean {
  return element?.closest(`.${LAYER}`) != null;
}

/** Whether an element is an opener's: in what it draws, or holding it (the region the keyboard is placed on). */
type Owns = (at: Element) => boolean;

const openers = new Map<Owns, () => void>();
let documentLine: (() => void) | undefined;

/**
 * What `owns` says is its opens the command line in itself when it has the
 * keys (an Editor: as its `:` does). Returns the unregistering.
 */
export function registerLineOpener(owns: Owns, open: () => void): () => void {
  openers.set(owns, open);
  return () => {
    if (openers.get(owns) === open) openers.delete(owns);
  };
}

/** The document's own line, opened where nothing that has the keys has one. */
export function setDocumentLine(open: () => void): () => void {
  documentLine = open;
  return () => {
    if (documentLine === open) documentLine = undefined;
  };
}

/**
 * `<D-q>:`: the command line, in what has the keys (`at`: the focused
 * element, or the region the keyboard is placed on). A line already open
 * keeps them.
 */
export function openCommandLine(at: Element | null | undefined): void {
  if (inCommandLine(at ?? null)) return;
  const open = openerFor(at) ?? documentLine;
  if (open === undefined)
    throw new Error("the command line: nothing here opens it");
  // Drawn and given the keys now, not at React's next turn: a key typed
  // right after `<D-q>:` comes as the next task and must find the line.
  flushSync(open);
}

function openerFor(at: Element | null | undefined): (() => void) | undefined {
  if (at == null || at === at.ownerDocument.body) return undefined;
  for (const [owns, open] of openers) if (owns(at)) return open;
  return undefined;
}
