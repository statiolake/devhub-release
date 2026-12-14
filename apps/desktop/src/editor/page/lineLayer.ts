/**
 * Where the one command line is (`docs/keybindings.md` "Where it is typed"):
 * one layer of the window's document, at the top of the window where its
 * sheets drop, whatever opened the line — the Editor's `:` `/` `?`, a code
 * view's `/` `?`, `<D-q>:` anywhere. Every line is drawn into it
 * (`CommandLine.tsx`), so there is no second place and no second look.
 *
 * And what `<D-q>:` opens a line in: what has the keys. An Editor (its
 * page) registers how a line is opened in it (`registerLineOpener`): the
 * line opens there as `:` opens it, so `<D-q>:` and `:` are one key there.
 * Anywhere else the line is the document's (`setDocumentLine`), with no
 * Editor to run in.
 */

import { flushSync } from "react-dom";

const LAYER = "devhub-command-line-layer";

/** The layer every command line is drawn in: one per document, made when first asked for. */
export function lineLayer(doc: Document): HTMLElement {
  const there = doc.querySelector<HTMLElement>(`.${LAYER}`);
  if (there !== null) return there;
  const layer = doc.createElement("div");
  layer.className = LAYER;
  doc.body.append(layer);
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

const openers = new Map<Element, () => void>();
let documentLine: (() => void) | undefined;

/**
 * `element` opens the command line in itself when it has the keys (an
 * Editor's page: as its `:` does). Returns the unregistering.
 */
export function registerLineOpener(
  element: Element,
  open: () => void,
): () => void {
  openers.set(element, open);
  return () => {
    if (openers.get(element) === open) openers.delete(element);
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
  for (const [element, open] of openers)
    if (element.contains(at) || at.contains(element)) return open;
  return undefined;
}
