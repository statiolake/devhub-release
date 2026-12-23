/**
 * What the pointer does from a press until it lets go: what a divider
 * (`components/Divider.tsx`) and a pane's grip (`pane/usePaneDrag.ts`) are
 * dragged by.
 *
 * **A drag is its pointer's, and only the pointer ends it.** The document's
 * focus says nothing of the pointer: a press on a divider beside a browser's
 * page that has the keys gives the document the focus and, a few
 * milliseconds later, takes it away again (the keys go back to the page,
 * `window/keyboard.ts`), with the button held and the pointer moving on. So
 * a `blur` ends nothing. A release this window never heard is found out by
 * the next move, which holds no button.
 *
 * **The press takes the pointer** (`setPointerCapture`), so every move and
 * the release are the document's, over an iframe, over a browser's page (a
 * view of main's over the document, `main/browser/tabViews.ts`) and outside
 * the window: nothing under the pointer hears the drag, and nothing has to
 * be moved out of its way.
 */

import { useLayoutEffect } from "react";

/**
 * How a drag ended. `let-go`: the button came up. `lost`: the pointer is no
 * longer the drag's (`pointercancel`, its capture gone, a move with no
 * button held). `given-up`: its owner ended it (Escape, the element gone).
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
  ];
  for (const [type, heard] of listeners)
    window.addEventListener(type, heard, true);
  on.setPointerCapture(pointer);
  return () => {
    end("given-up");
  };
}

/**
 * Follow the pointer that took hold of a sash (`.mac-sash`: the shell's
 * `Divider`, a frame's `<dh-splitter>`), whose sides lie along `axis`. What
 * is dragged is told how far the pointer has gone from where it took hold,
 * never where it is, and nothing until it has moved; `ended` says whether it
 * had, and whether what is drawn stays or was given up. The body wears the
 * drag's mark while it lasts.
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
    readonly axis: "row" | "column";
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
      const by = at(event) - from;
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
