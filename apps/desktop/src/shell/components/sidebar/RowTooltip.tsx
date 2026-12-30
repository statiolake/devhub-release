/**
 * The Sidebar's tooltips: when, about which row and what they say. The window's
 * tooltip draws them (`tooltip/TooltipApp.tsx`), over the whole window, and
 * `tooltipRect` says where.
 *
 * The anchor is the row's box clipped to the Sidebar's region, because a row
 * scrolled half out of the column has half a row on screen.
 */

import { clamp } from "../../../model/clamp";
import { keyOfRegion, regionOf } from "../../window/focusAt";
import { type WorkspaceId, readId } from "../../../model/ids";
import { useCallback, useEffect, useRef } from "react";
import { regionKey } from "../../../model/windowLayout";
import type { TooltipLine } from "../../tooltip/lines";
import {
  hideTooltip,
  releaseTooltip,
  showTooltip,
} from "../../tooltip/tooltipState";
import type { PromptCacheWire } from "../../../ipc/appShell";
import { promptCacheFacts } from "./promptCacheFacts";
import { tooltipLines } from "./rowDescription";
import { SETTLED_MS } from "../../../model/hand";

/**
 * How often a tooltip that is up is compared with its row: a prompt cache
 * counts down, and what a branch is about is read again because somebody looks
 * (`onLook`). Only what changed is drawn again.
 */
const LIVE_TICK_MS = 1000;

/**
 * How long the pointer rests on a Workspace's row before it counts as somebody
 * looking at it (`onLook`): one that crosses the Sidebar asks nothing of GitHub.
 */
const LOOK_REST_MS = SETTLED_MS;

/**
 * How long the pointer is on a row before its tooltip is drawn: not at all. It
 * is a timer rather than a call, so that a row left inside the same turn of the
 * event loop (an `over` and an `out` in one dispatch) raises nothing, and so
 * that the floating Sidebar has opened before the row is asked (`generation`).
 * Flicker is guarded by `RELEASE_GRACE_MS` (`tooltip/tooltipState.ts`).
 */
const HOVER_DELAY_MS = 0;

/**
 * What this element has to say, as the lines a tooltip draws: a row's facts
 * (`rowDescription.ts`), carried as `data-tooltip-lines`, or the one line of
 * `data-tooltip`. Nothing smaller in a row carries one: the pointer on any
 * mark, glyph or button of it is the pointer on its row, and what they would
 * have said is a line in the row's.
 *
 * It is on the element rather than in a map from row id, because *which*
 * element the pointer came to rest on is the whole question.
 */
export function tooltipFor(
  element: HTMLElement,
  now: number = Date.now(),
): readonly TooltipLine[] | undefined {
  const rich = element.dataset["tooltipLines"];
  if (rich !== undefined && rich !== "") {
    const parsed: unknown = JSON.parse(rich);
    const lines = Array.isArray(parsed) ? (parsed as TooltipLine[]) : [];
    const cache = element.dataset["tooltipCache"];
    const all =
      cache === undefined || cache === ""
        ? lines
        : [
            ...lines,
            ...tooltipLines(
              promptCacheFacts(JSON.parse(cache) as PromptCacheWire, now),
            ),
          ];
    return all.length > 0 ? all : undefined;
  }
  const text = element.dataset["tooltip"];
  return text === undefined || text === "" ? undefined : [{ text }];
}

export interface RowTooltipProps {
  /**
   * The floating Sidebar's count of openings and closings: a row the pointer
   * arrived on as the card opened or closed raises nothing
   * (`useSidebarOverlay.ts` says why).
   */
  readonly generation?: () => number;
  /**
   * Somebody looks at this Workspace's row: what it says is read again if it is
   * old.
   */
  readonly onLook?: (workspaceId: WorkspaceId) => void;
}

/**
 * Whether `target` is in the Sidebar's region of the window's document, or (a
 * test drawing the Sidebar alone) in no region at all.
 */
function inSidebar(target: Element): boolean {
  const region = regionOf(target);
  return (
    region === null || keyOfRegion(region) === regionKey({ kind: "sidebar" })
  );
}

export function RowTooltip({ generation, onLook }: RowTooltipProps = {}) {
  const hide = useCallback(() => {
    hideTooltip();
  }, []);

  /**
   * The pointer may have left *for* the box, which holds links: a grace, not an
   * end. A scroll, a resize, the window losing focus and the keyboard leaving a
   * row `hide` at once.
   */
  const release = useCallback(() => {
    releaseTooltip();
  }, []);

  const ticking = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const tick = useRef<() => void>(() => undefined);

  /** What the tooltip up now says, and about which element. */
  const shown = useRef<{ element: HTMLElement; text: string } | undefined>(
    undefined,
  );

  const show = useCallback((element: HTMLElement) => {
    const lines = tooltipFor(element);
    if (lines === undefined) return;
    shown.current = { element, text: JSON.stringify(lines) };
    const own = element.getBoundingClientRect();
    // Level with the *row*, whatever in it the pointer is on. Across, it is the
    // element's own box.
    const row = element.closest<HTMLElement>(".sidebar-row");
    const level = row === null ? own : row.getBoundingClientRect();
    // `top` and `bottom` are clipped independently so that a row leaving by
    // either edge shrinks rather than moves.
    const column =
      regionOf(element)?.getBoundingClientRect() ??
      new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    const top = clamp(level.top, column.top, column.bottom);
    const bottom = clamp(level.top + level.height, column.top, column.bottom);
    if (bottom <= top) return;
    showTooltip({
      lines,
      anchor: {
        x: own.left,
        y: top,
        width: Math.min(own.width, column.width),
        height: bottom - top,
      },
    });
    if (ticking.current === undefined)
      ticking.current = setInterval(() => {
        tick.current();
      }, LIVE_TICK_MS);
  }, []);

  const anchor = useRef<HTMLElement | null>(null);
  const resting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const looking = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const looked = useRef(onLook);
  useEffect(() => {
    looked.current = onLook;
  }, [onLook]);

  useEffect(() => {
    const cancelRest = () => {
      clearTimeout(looking.current);
      if (resting.current === undefined) return;
      clearTimeout(resting.current);
      resting.current = undefined;
    };
    const lookAt = (element: HTMLElement) => {
      const workspaceId = readId<WorkspaceId>(
        element.dataset["tooltipWorkspace"],
      );
      if (workspaceId === undefined) return;
      looking.current = setTimeout(() => {
        looked.current?.(workspaceId);
      }, LOOK_REST_MS);
    };
    const anchorFor = (event: Event): HTMLElement | undefined => {
      const target = event.target;
      if (!(target instanceof Element)) return undefined;
      const element = target.closest<HTMLElement>(
        "[data-tooltip], [data-tooltip-lines]",
      );
      if (!element || element === anchor.current) return undefined;
      if (!inSidebar(element)) return undefined;
      return element;
    };
    const pointerEnter = (event: Event) => {
      const element = anchorFor(event);
      if (!element) return;
      cancelRest();
      anchor.current = element;
      lookAt(element);
      const arrivedIn = generation?.();
      resting.current = setTimeout(() => {
        resting.current = undefined;
        if (anchor.current !== element) return;
        if (generation !== undefined && generation() !== arrivedIn) return;
        show(element);
      }, HOVER_DELAY_MS);
    };
    const keyboardEnter = (event: Event) => {
      const element = anchorFor(event);
      if (!element) return;
      cancelRest();
      anchor.current = element;
      lookAt(element);
      show(element);
    };
    const left = (event: Event): boolean => {
      const target = event.target;
      if (!(target instanceof Element)) return false;
      if (!anchor.current || !anchor.current.contains(target)) return false;
      cancelRest();
      anchor.current = null;
      return true;
    };
    const pointerLeave = (event: Event) => {
      if (left(event)) release();
    };
    const keyboardLeave = (event: Event) => {
      if (left(event)) hide();
    };
    document.addEventListener("pointerover", pointerEnter);
    document.addEventListener("pointerout", pointerLeave);
    document.addEventListener("focusin", keyboardEnter);
    document.addEventListener("focusout", keyboardLeave);
    // Anything that can move the row out from under the tooltip takes it
    // down rather than leaving it pointing at nothing: a scroll in the
    // Sidebar, not one in a conversation streaming beside it.
    const scrolled = (event: Event) => {
      const target = event.target;
      if (target instanceof Element ? inSidebar(target) : true) hide();
    };
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    const stopTicking = () => {
      clearInterval(ticking.current);
      ticking.current = undefined;
    };
    tick.current = () => {
      const current = shown.current;
      if (current === undefined || anchor.current !== current.element) {
        stopTicking();
        return;
      }
      const lines = tooltipFor(current.element);
      if (lines !== undefined && JSON.stringify(lines) !== current.text)
        show(current.element);
    };
    return () => {
      stopTicking();
      cancelRest();
      // It is drawn by the window's tooltip, not here, and would outlive this
      // component.
      hide();
      document.removeEventListener("pointerover", pointerEnter);
      document.removeEventListener("pointerout", pointerLeave);
      document.removeEventListener("focusin", keyboardEnter);
      document.removeEventListener("focusout", keyboardLeave);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, [generation, hide, release, show]);

  return null;
}
