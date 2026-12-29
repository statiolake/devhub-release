/**
 * Which pane the pointer is in, and which pane's handle it asks for
 * (`handleZone.ts`). Read off the window, since a page's own region is over
 * the tree's.
 *
 * A web page in a browser's pane is a native view over the document: the
 * pointer going into one is heard here as leaving the document, from inside
 * that pane's box, and nothing more until it comes back.
 */

import type { PageId } from "../../model/pageId";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { LayoutRect } from "../../model/geometry";
import {
  asksForHandle,
  HANDLE_REST_MS,
  keepsHandle,
  paneAt,
} from "./handleZone";

export interface HandleAsk {
  /** The pane whose handle was asked for. */
  readonly near: PageId | undefined;
  /** The pane the pointer is in, or in whose corner of the gap it is. */
  readonly over: PageId | undefined;
}

export function useHandleAsk(
  root: RefObject<HTMLElement | null>,
  boxes: ReadonlyMap<PageId, LayoutRect> | undefined,
  /** Whether what a pane shows is a native view. */
  native: (pane: PageId) => boolean,
): HandleAsk {
  const [near, setNear] = useState<PageId>();
  const [over, setOver] = useState<PageId>();
  const now = useRef({ boxes, native });
  now.current = { boxes, native };
  useEffect(() => {
    let open: PageId | undefined;
    let asked: PageId | undefined;
    let resting: number | undefined;
    // A press is about what is under it (the gap is the divider's grab), so
    // from it on nothing asks, until the pointer has let go and gone out of
    // the corners: a divider's drag opens no handle, nor does its end.
    let pressed = false;
    const say = (id: PageId | undefined) => {
      open = id;
      setNear(id);
    };
    const ask = (id: PageId | undefined) => {
      if (asked === id) return;
      asked = id;
      window.clearTimeout(resting);
      if (id !== undefined)
        resting = window.setTimeout(() => {
          say(id);
        }, HANDLE_REST_MS);
    };
    const placed = (event: PointerEvent) => {
      const origin = root.current?.getBoundingClientRect();
      return {
        x: event.clientX - (origin?.left ?? 0),
        y: event.clientY - (origin?.top ?? 0),
      };
    };
    const move = (event: PointerEvent) => {
      const all = now.current.boxes;
      if (all === undefined) return;
      const at = placed(event);
      const corner = asksForHandle(all, at);
      setOver(corner ?? paneAt(all, at));
      const box = open === undefined ? undefined : all.get(open);
      if (box !== undefined && keepsHandle(box, at)) return;
      if (open !== undefined) say(undefined);
      pressed &&= event.buttons !== 0 || corner !== undefined;
      ask(pressed ? undefined : corner);
    };
    const putAway = () => {
      ask(undefined);
      say(undefined);
    };
    const press = () => {
      pressed = true;
      putAway();
    };
    const leave = (event: PointerEvent) => {
      pressed &&= event.buttons !== 0;
      putAway();
      const into = paneAt(now.current.boxes ?? new Map(), placed(event));
      setOver(
        into !== undefined && now.current.native(into) ? into : undefined,
      );
    };
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerdown", press, {
      capture: true,
      passive: true,
    });
    document.addEventListener("pointerleave", leave);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", press, { capture: true });
      document.removeEventListener("pointerleave", leave);
      window.clearTimeout(resting);
    };
  }, [root]);
  return { near, over };
}
