/**
 * What a drag looks like while it is in the air (`docs/design-language.md`,
 * "Dragging a pane"): the one drop mark, over the place that would take it,
 * and beside the pointer what is dragged and, in words, what letting go does
 * there. Whoever knows where a drag would land draws it here — the router
 * for a page (`router.ts`), the layout for a pane's sides
 * (`pane/usePaneDrag.ts`) — so there is one mark and one picture, whatever is
 * dragged and wherever it is.
 *
 * The mark is over the pages, in the window's coordinates, taking no input:
 * it grows out of the pointer, and goes from place to place as one box. What
 * is beside the pointer is a float of the window's (`window/floats.ts`), and
 * follows the pointer with no motion.
 */

import { placedAt, type LayoutRect, type Point } from "../../model/geometry";
import { boxFrom, fade, motionMs } from "../motion";
import { floatLayer } from "../window/floats";
import "./pageDrops.css";

export interface DragWords {
  /**
   * Only where DevHub draws what is dragged itself: the browser draws a row it
   * drags.
   */
  readonly name?: string | undefined;
  readonly says?: string | undefined;
  /** Why not, or more of what it does. */
  readonly more?: string | undefined;
  readonly hint?: string | undefined;
  /** Letting go here does nothing, and `more` says why. */
  readonly refused?: boolean;
}

export interface DragPicture {
  readonly mark?: LayoutRect | undefined;
  readonly words?: (DragWords & Point) | undefined;
}

/** How far from the pointer the words begin, and from the window's edges they end (`--space-3`). */
export const WORDS_AWAY = 12;

let mark:
  | {
      readonly element: HTMLElement;
      at: string;
      moving?: Animation | undefined;
    }
  | undefined;
let words: { readonly element: HTMLElement; readonly said: string } | undefined;

/** How large the mark is as it comes out of the pointer, of its size there. */
const COMES_AT = 0.6;

/** `rect` as the mark comes out of `pointer`; out of its own middle where there is none. */
function outOf(rect: LayoutRect, pointer: Point | undefined): LayoutRect {
  const from = pointer ?? {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };
  return {
    x: from.x + (rect.x - from.x) * COMES_AT,
    y: from.y + (rect.y - from.y) * COMES_AT,
    width: rect.width * COMES_AT,
    height: rect.height * COMES_AT,
  };
}

/** It goes where it is drawn now, which may be on its way. */
function leaveMark({ element, moving }: NonNullable<typeof mark>): void {
  const opacity = Number(getComputedStyle(element).opacity);
  Object.assign(element.style, placedAt(element.getBoundingClientRect()));
  moving?.cancel();
  const going = fade(element, opacity, 0);
  if (going === undefined) {
    element.remove();
    return;
  }
  element.dataset["leaving"] = "";
  setTimeout(() => {
    element.remove();
  }, motionMs("--motion-fast"));
}

function drawMark(
  rect: LayoutRect | undefined,
  pointer: Point | undefined,
): void {
  const at = rect === undefined ? undefined : JSON.stringify(rect);
  if (mark?.at === at) return;
  if (rect === undefined || at === undefined) {
    if (mark !== undefined) leaveMark(mark);
    mark = undefined;
    return;
  }
  if (mark === undefined) {
    const element = document.createElement("div");
    element.className = "drop-mark";
    Object.assign(element.style, placedAt(rect));
    document.body.append(element);
    mark = { element, at };
    mark.moving = boxFrom(element, outOf(rect, pointer), rect, 0);
    return;
  }
  const { element, moving } = mark;
  const from = element.getBoundingClientRect();
  const opacity = Number(getComputedStyle(element).opacity);
  moving?.cancel();
  Object.assign(element.style, placedAt(rect));
  mark.at = at;
  mark.moving = boxFrom(element, from, rect, opacity);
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

/** What is not given is not drawn. */
export function drawDrag(picture: DragPicture): void {
  drawMark(picture.mark, picture.words);
  drawWords(picture.words);
}

export function clearDrag(): void {
  drawDrag({});
}

/** Where the picture beside the pointer is, while there is one: where what is dragged was last seen. */
export function dragSeenAt(): DOMRect | undefined {
  return words?.element.getBoundingClientRect();
}
