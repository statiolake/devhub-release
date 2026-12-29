/**
 * What a drag looks like while it is in the air (`docs/design-language.md`,
 * "Dragging a pane"): the one drop mark, over the place that would take it,
 * and beside the pointer what is dragged and, in words, what letting go does
 * there. Whoever knows where a drag would land draws it here — the router
 * for a page (`router.ts`), the layout for a pane's sides
 * (`pane/usePaneDrag.ts`) — so there is one mark and one picture, whatever is
 * dragged and wherever it is.
 *
 * The mark is over the pages, in the window's coordinates, taking no input;
 * moved, the old one fades as the new one comes. What is beside the pointer
 * is a float of the window's (`window/floats.ts`), and follows the pointer
 * with no motion. While it is shown every browser page is a still of itself,
 * so a drag of files, which such a page may take itself, says no words.
 */

import { placedAt, type LayoutRect, type Point } from "../../model/geometry";
import { motionMs } from "../motion";
import { floatLayer } from "../window/floats";
import "./pageDrops.css";

/** What is said beside the pointer. */
export interface DragWords {
  /** What is dragged, where DevHub draws it itself: the browser draws a row it drags. */
  readonly name?: string | undefined;
  /** What letting go here does, or that it does nothing. */
  readonly says?: string | undefined;
  /** Why not, or more of what it does. */
  readonly more?: string | undefined;
  /** Another way to let go here. */
  readonly hint?: string | undefined;
  /** Letting go here does nothing, and `more` says why. */
  readonly refused?: boolean;
}

export interface DragPicture {
  /** The place that would take it; none: nothing does. */
  readonly mark?: LayoutRect | undefined;
  /** What is said, and where the pointer is. */
  readonly words?: (DragWords & Point) | undefined;
}

/** How far from the pointer the words begin, and from the window's edges they end (`--space-3`). */
export const WORDS_AWAY = 12;

let mark: { readonly element: HTMLElement; readonly at: string } | undefined;
let words: { readonly element: HTMLElement; readonly said: string } | undefined;

function drawMark(rect: LayoutRect | undefined): void {
  const at = rect === undefined ? undefined : JSON.stringify(rect);
  if (mark?.at === at) return;
  const was = mark?.element;
  mark = undefined;
  if (was !== undefined) {
    const fade = motionMs("--motion-fast");
    if (fade === 0) was.remove();
    else {
      was.dataset["leaving"] = "";
      setTimeout(() => {
        was.remove();
      }, fade);
    }
  }
  if (rect === undefined || at === undefined) return;
  const element = document.createElement("div");
  element.className = "drop-mark";
  Object.assign(element.style, placedAt(rect));
  document.body.append(element);
  mark = { element, at };
}

function line(className: string, text: string): HTMLElement {
  const element = document.createElement("span");
  element.className = className;
  element.textContent = text;
  return element;
}

function drawWords(now: DragPicture["words"]): void {
  if (now === undefined || (now.name === undefined && now.says === undefined)) {
    words?.element.remove();
    words = undefined;
    return;
  }
  const { x, y, ...said } = now;
  const key = JSON.stringify(said);
  if (words?.said !== key) {
    // Kept as its words change: it arrives once.
    const element = words?.element ?? document.createElement("div");
    element.className = "mac-float drag-words";
    element.setAttribute("aria-hidden", "true");
    element.toggleAttribute("data-refused", said.refused === true);
    element.replaceChildren(
      ...(said.name === undefined ? [] : [line("drag-words-name", said.name)]),
      ...(said.says === undefined ? [] : [line("drag-words-says", said.says)]),
      ...(said.more === undefined ? [] : [line("drag-words-more", said.more)]),
      ...(said.hint === undefined ? [] : [line("drag-words-hint", said.hint)]),
    );
    if (!element.isConnected) floatLayer().append(element);
    words = { element, said: key };
  }
  // Beside the pointer, below and right of it; on its other side where the
  // window ends.
  const { element } = words;
  const { offsetWidth: width, offsetHeight: height } = element;
  const beside = (at: number, size: number, room: number) =>
    at + WORDS_AWAY + size <= room - WORDS_AWAY
      ? at + WORDS_AWAY
      : Math.max(WORDS_AWAY, at - WORDS_AWAY - size);
  element.style.transform = `translate(${String(beside(x, width, window.innerWidth))}px, ${String(beside(y, height, window.innerHeight))}px)`;
}

/** The drag as it is now, whole: what is not given is not drawn. */
export function drawDrag(picture: DragPicture): void {
  drawMark(picture.mark);
  drawWords(picture.words);
}

/** No drag: nothing is drawn of one. */
export function clearDrag(): void {
  drawDrag({});
}

/** Where the picture beside the pointer is, while there is one: where what is dragged was last seen. */
export function dragSeenAt(): DOMRect | undefined {
  return words?.element.getBoundingClientRect();
}
