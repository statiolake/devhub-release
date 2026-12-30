/**
 * What the pointer does from a press until it lets go: what a divider
 * (`components/Divider.tsx`), a pane's grip (`pane/usePaneDrag.ts`) and the
 * Smart Buttons (`agents/SmartButtons.tsx`) are dragged by.
 *
 * **A drag is its pointer's, and only the pointer ends it.** The document's
 * focus says nothing of the pointer: a press on a divider beside a browser's
 * page that has the keys gives the document the focus and, a few
 * milliseconds later, takes it away again (the keys go back to the page,
 * `window/keyboard.ts`), with the button held and the pointer moving on. So
 * a `blur` ends nothing. A release this window never heard is found out by
 * the next move, which holds no button, by a context menu, which takes the
 * pointer, or by the page going out of sight.
 *
 * **The press takes the pointer** (`setPointerCapture`), so every move and
 * the release are the document's, over an iframe, over a browser's page (a
 * view of main's over the document, `main/browser/tabViews.ts`) and outside
 * the window: nothing under the pointer hears the drag, and nothing has to
 * be moved out of its way. Where a press may be a click after all
 * (`followDrag`), what takes it is the button pressed.
 *
 * **Escape gives any drag up**, and is no one else's while it lasts.
 */

import type { SplitAxis } from "../../model/layoutShape";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { isDrag } from "../../model/hand";
import { hostPlatform } from "../../model/keyNotation";
import { ownPixels } from "../cssZoom";

/**
 * How a drag ended. `let-go`: the button came up. `lost`: the pointer is no
 * longer the drag's (`pointercancel`, its capture gone, or a release never
 * heard: the top). `given-up`: Escape, or its owner ended it (the element
 * gone).
 */
export type DragEnd = "let-go" | "lost" | "given-up";

export interface PointerDrag {
  /** What holds the pointer, and shows its cursor, while it lasts. */
  readonly on: Element;
  readonly moved: (event: PointerEvent) => void;
  /** Once, however it ends; no more of the pointer is heard. */
  readonly ended: (how: DragEnd) => void;
}

/**
 * Whether a press takes hold of what can be dragged: the main button of the
 * pointer that leads, and not a Mac's Ctrl-click, which is its right-click.
 */
export function takesHold(
  press: Pick<PointerEvent, "button" | "isPrimary" | "ctrlKey">,
): boolean {
  return (
    press.button === 0 &&
    press.isPrimary &&
    !(press.ctrlKey && hostPlatform() === "mac")
  );
}

/**
 * Follow the pointer that made `press` (its main button down) until it lets
 * go. Returns what gives the drag up.
 */
export function followPointer(
  press: PointerEvent,
  { on, moved, ended }: PointerDrag,
): () => void {
  const pointer = press.pointerId;
  let over = false;
  const end = (how: DragEnd) => {
    if (over) return;
    over = true;
    for (const [type, heard] of listeners)
      window.removeEventListener(type, heard, true);
    document.removeEventListener("visibilitychange", hidden);
    if (on.hasPointerCapture(pointer)) on.releasePointerCapture(pointer);
    ended(how);
  };
  /** What `heard` does, for this pointer's events alone. */
  const its = (heard: (event: PointerEvent) => void) => (event: Event) => {
    if ((event as PointerEvent).pointerId === pointer)
      heard(event as PointerEvent);
  };
  const lost = its(() => {
    end("lost");
  });
  const hidden = () => {
    if (document.visibilityState === "hidden") end("lost");
  };
  // On the window, ahead of whatever is under the pointer: `on` may leave
  // the document under the drag, and its capture with it.
  const listeners: readonly (readonly [string, (event: Event) => void])[] = [
    [
      "pointermove",
      its((event) => {
        if ((event.buttons & 1) === 0) end("lost");
        else moved(event);
      }),
    ],
    [
      "pointerup",
      its(() => {
        end("let-go");
      }),
    ],
    ["pointercancel", lost],
    ["lostpointercapture", lost],
    [
      "contextmenu",
      () => {
        end("lost");
      },
    ],
    [
      "keydown",
      (event) => {
        // Whatever is held with it (not `isLeaving`): a drag has modifiers of
        // its own, held down as it is given up.
        if ((event as KeyboardEvent).key !== "Escape") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        end("given-up");
      },
    ],
  ];
  for (const [type, heard] of listeners)
    window.addEventListener(type, heard, true);
  document.addEventListener("visibilitychange", hidden);
  on.setPointerCapture(pointer);
  return () => {
    end("given-up");
  };
}

/**
 * Follow a press that may be a click or a drag: `moved` hears nothing until
 * the pointer has gone as far as a drag does (`isDrag`), and `ended` says
 * whether it had. The click a drag ends in presses nothing, whatever it
 * lands on; the click of a press that was no drag is a click.
 */
export function followDrag(
  press: PointerEvent,
  {
    on,
    moved,
    ended,
  }: Omit<PointerDrag, "ended"> & {
    readonly ended: (how: DragEnd, moved: boolean) => void;
  },
): () => void {
  let has = false;
  return followPointer(press, {
    on,
    moved: (event) => {
      has ||= isDrag(
        event.clientX - press.clientX,
        event.clientY - press.clientY,
      );
      if (has) moved(event);
    },
    ended: (how) => {
      // A pointer the drag lost brings no click.
      if (has && how !== "lost") dropClick();
      ended(how, has);
    },
  });
}

/** Whether a pointer made a click: a key's, a reader's or a script's has `detail` 0. */
export const madeByPointer = (click: { readonly detail: number }): boolean =>
  click.detail > 0;

/**
 * Keep the click of the press just followed from pressing anything. It
 * comes with the release for a mouse, some time after it for a finger that
 * moved no further than a tap may, or not at all: waited for until the next
 * press. A click no pointer made is not it.
 */
function dropClick(): void {
  const click = (event: Event) => {
    if (!madeByPointer(event as MouseEvent)) return;
    event.preventDefault();
    event.stopPropagation();
    done();
  };
  const done = () => {
    window.removeEventListener("click", click, true);
    window.removeEventListener("pointerdown", done, true);
  };
  window.addEventListener("click", click, true);
  window.addEventListener("pointerdown", done, true);
}

/**
 * Follow the pointer that took hold of a sash (`.mac-sash`: the shell's
 * `Divider`, whose header says what is told; a frame's `<dh-splitter>`),
 * whose sides lie along `axis`. `moved` counts in the sash's own pixels
 * (`cssZoom.ts`). The body wears the drag's mark while it lasts.
 */
export function followSash(
  press: PointerEvent,
  {
    on,
    axis,
    moved,
    ended,
  }: {
    readonly on: Element;
    readonly axis: SplitAxis;
    readonly moved: (by: number) => void;
    readonly ended: (end: {
      readonly moved: boolean;
      readonly kept: boolean;
    }) => void;
  },
): () => void {
  const at = (event: PointerEvent) =>
    axis === "row" ? event.clientX : event.clientY;
  const from = at(press);
  const mark: DragMark = `is-resizing-${axis}`;
  const { body } = on.ownerDocument;
  let has = false;
  body.classList.add(mark);
  return followPointer(press, {
    on,
    moved: (event) => {
      const by = ownPixels(on, at(event) - from);
      has ||= by !== 0;
      if (has) moved(by);
    },
    ended: (how) => {
      body.classList.remove(mark);
      ended({ moved: has, kept: how !== "given-up" });
    },
  });
}

/**
 * What gives up the drag under way, for whoever begins one to put there and to
 * take away at its end: an element that goes while it is dragged gives its
 * drag up.
 */
export function useGiveUp(): RefObject<(() => void) | undefined> {
  const giveUp = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => giveUp.current?.(), []);
  return giveUp;
}

/**
 * What the pointer holds, on the body while it does: its cursor over all of
 * the document, and no text selected on the way (`styles/macos.css`,
 * `pane/panePage.css`).
 */
export type DragMark =
  | "is-resizing-row"
  | "is-resizing-column"
  | "is-moving-pane";

export function useDragMark(mark: DragMark | undefined): void {
  useLayoutEffect(() => {
    if (mark === undefined) return undefined;
    document.body.classList.add(mark);
    return () => {
      document.body.classList.remove(mark);
    };
  }, [mark]);
}
