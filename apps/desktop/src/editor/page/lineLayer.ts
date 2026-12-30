/**
 * The one layer of the window's document every command line is drawn into
 * (`docs/keybindings.md` "Where it is typed"), in the float layer
 * (`shell/window/floats.ts`) with all it draws out of its box: its completion
 * menu, the menu's details, its hovers.
 *
 * And what `open_command_line` opens a line in: an Editor registers how one is
 * opened in it (`registerLineOpener`), and anywhere else the line is the
 * document's (`setDocumentLine`).
 */

import { flushSync } from "react-dom";
import { floatLayer } from "../../shell/window/floats";

const LAYER = "devhub-command-line-layer";

/** One per document, made when first asked for. */
export function lineLayer(doc: Document): HTMLElement {
  const there = doc.querySelector<HTMLElement>(`.${LAYER}`);
  if (there !== null) return there;
  const layer = doc.createElement("div");
  layer.className = LAYER;
  floatLayer(doc).append(layer);
  return layer;
}

export function lineDrawn(doc: Document): boolean {
  return doc.querySelector(`.${LAYER} > *`) !== null;
}

/** In its field or its menu. */
export function inCommandLine(element: Element | null): boolean {
  return element?.closest(`.${LAYER}`) != null;
}

/**
 * An element is an opener's when it is in what it draws, or holds it (the
 * region the keyboard is placed on).
 */
type Owns = (at: Element) => boolean;

const openers = new Map<Owns, () => void>();
let documentLine: (() => void) | undefined;

/** Returns the unregistering. */
export function registerLineOpener(owns: Owns, open: () => void): () => void {
  openers.set(owns, open);
  return () => {
    if (openers.get(owns) === open) openers.delete(owns);
  };
}

/** The line opened where nothing that has the keys has one of its own. */
export function setDocumentLine(open: () => void): () => void {
  documentLine = open;
  return () => {
    if (documentLine === open) documentLine = undefined;
  };
}

/**
 * `at`: the focused element, or the region the keyboard is placed on. A line
 * already open keeps the keys.
 */
export function openCommandLine(at: Element | null | undefined): void {
  if (inCommandLine(at ?? null)) return;
  const open = openerFor(at) ?? documentLine;
  if (open === undefined)
    throw new Error("the command line: nothing here opens it");
  // Drawn now, not at React's next turn: a key typed right after comes as the
  // next task and must find the line.
  flushSync(open);
}

function openerFor(at: Element | null | undefined): (() => void) | undefined {
  if (at == null || at === at.ownerDocument.body) return undefined;
  for (const [owns, open] of openers) if (owns(at)) return open;
  return undefined;
}
