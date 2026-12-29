/**
 * The Sidebar's tooltips — decided here, drawn by the window's tooltip
 * (`tooltip/TooltipApp.tsx`).
 *
 * They were `title` attributes first: Chromium's own widget, positioned by
 * the browser. Then a `<div>` inside the Sidebar's column, which clipped the
 * rail's glyph tooltip to a 42px ribbon. The box is now drawn over the whole
 * window, beside the row (`tooltipRect`), so it may run out over the editor
 * and there is no width at which it stops being readable. This component
 * keeps the three things only the row can know:
 *
 * - **When.** As soon as the pointer is on a row (`HOVER_DELAY_MS`
 *   is 0), and as soon as the keyboard reaches one. A pointer that
 *   passes over a row inside one event turn still raises nothing.
 * - **One tooltip for the whole tree**, not one per row (`tooltipState.ts`
 *   holds one).
 * - **What it says.** The row's description (`rowDescription.ts`), which is
 *   also its accessible name: one composition, two readers, so they cannot
 *   drift.
 *
 * The anchor is the row's box in the window (every region is one document,
 * so a client rectangle is the window's), clipped to the Sidebar's region,
 * because a row scrolled half out of the column has half a row on screen.
 * Nothing here decides *where* the box goes: `tooltipRect` flips and clamps
 * it against the window.
 */

import { clamp } from "../../../model/clamp";
import { keyOfRegion, regionOf } from "../../window/focusAt";
import { workspaceIdWritten, type WorkspaceId } from "../../../model/ids";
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
 * (`onLook`). Only the lines that changed are sent, so this is a second's
 * clock, not a second's redraw.
 */
const LIVE_TICK_MS = 1000;

/**
 * How long the pointer rests on a Workspace's row before it counts as somebody
 * looking at it (`onLook`): one that crosses the Sidebar asks nothing of GitHub.
 */
const LOOK_REST_MS = SETTLED_MS;

/**
 * How long the pointer is on a row before its tooltip is drawn: not at all.
 *
 * It was 300 ms, a rest the pointer had to make first, and the person found a
 * tooltip that waits to be a tooltip that is not there. It is still a timer
 * rather than a call, so that a row left inside the same turn of the event
 * loop — an `over` and an `out` in one dispatch — raises nothing, and so that
 * the floating Sidebar has opened before the row is asked (see `generation`).
 * The flicker it used to guard is guarded where it is decided now: a tooltip
 * being left is held for `RELEASE_GRACE_MS` (`tooltip/tooltipState.ts`).
 */
const HOVER_DELAY_MS = 0;

/**
 * What this element has to say, as the lines a tooltip draws.
 *
 * A row — and the usage limits — is a list of facts about something, composed
 * by `rowDescription.ts`, and carries it as `data-tooltip-lines`: the same
 * list the row's accessible name is made of, serialised onto the element that
 * raises it. Nothing smaller in the Sidebar carries one: no mark, glyph or
 * button inside a row has a hover of its own, so the pointer on any of them is
 * the pointer on its row, and what they would have said — why a close or a
 * stop failed, the Issue, the pull request — is a line in the row's. `data-tooltip`, a plain string, is still
 * read, for a one-line element; the Sidebar draws none today.
 *
 * It is on the element rather than in a lookup because *which* element the
 * pointer came to rest on is the whole question, and the answer is found by
 * `closest()` on the DOM. A map from row id to lines would be the same facts
 * kept in a second place, keyed by something the pointer does not carry.
 *
 * Bad JSON draws nothing rather than throwing: this runs on every pointer move
 * over the column, and the one thing a tooltip must never do is take the
 * Sidebar down with it. It cannot be bad in practice — the only writer is
 * `JSON.stringify` three files away — which is exactly why an exception here
 * would be unactionable noise.
 */
export function tooltipFor(
  element: HTMLElement,
  now: number = Date.now(),
): readonly TooltipLine[] | undefined {
  const rich = element.dataset["tooltipLines"];
  if (rich !== undefined && rich !== "") {
    const parsed: unknown = JSON.parse(rich);
    const lines = Array.isArray(parsed) ? (parsed as TooltipLine[]) : [];
    // An Agent's prompt cache is a countdown, so its line is composed at the
    // moment it is drawn rather than when the row was: see `LIVE_TICK_MS`.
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
   * The floating Sidebar's count of openings and closings
   * (`useSidebarOverlay.ts`). A row the pointer arrived on as the card opened
   * or closed raises nothing: the card already shows that row in full, and a
   * sentence about it beside the card is the rail's tooltip doubled up with
   * the overlay. The next row the pointer goes to is asked as usual.
   */
  readonly generation?: () => number;
  /**
   * Somebody looks at this Workspace's row: what it says is read again if it
   * is old, and the tooltip says it as it comes (`LIVE_TICK_MS`).
   */
  readonly onLook?: (workspaceId: WorkspaceId) => void;
}

/**
 * Whether `target` is the Sidebar's: in its region of the window's document,
 * or (a test drawing the Sidebar alone) in no region at all. Every region is
 * one document, and a row's tooltip is about the Sidebar's rows only.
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
   * The pointer left the row, which is not the same as the tooltip being over:
   * the box holds the links to the pages the row's facts name and may be what
   * the pointer left *for*. So this is a release: the tooltip is held for a
   * grace and stays if the pointer arrives on the box (`tooltipState.ts`).
   *
   * Everything else here still hides at once, through `hide`. A scroll, a
   * resize and the window losing focus are not questions about the pointer,
   * and neither is the keyboard leaving a row.
   */
  const release = useCallback(() => {
    releaseTooltip();
  }, []);

  /** The clock a tooltip that is up is compared with its row on (`show`). */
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
    // Level with the *row*, whatever in it the pointer is on: an Issue mark
    // or a stop button is a few pixels inside its row, and the box beside the
    // column is about the row it stands level with. Across, it is the
    // element's own box — the tooltip goes past the Sidebar's edge whatever
    // it is (`windowLayout.tooltipRect`).
    const row = element.closest<HTMLElement>(".sidebar-row");
    const level = row === null ? own : row.getBoundingClientRect();
    // Clipped to the column, because a row scrolled half out of it has half
    // a row on screen. `top` and `bottom` are clipped independently so that
    // a row leaving by either edge shrinks rather than moves.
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
    // Compared with its row while it is up, and only then (`tick`).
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
      const workspaceId = workspaceIdWritten(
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
    // On the next turn, not this one. See `HOVER_DELAY_MS`.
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
    // The keyboard chose the row; it is drawn at once.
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
    // The pointer may have left for the tooltip; see `release`.
    const pointerLeave = (event: Event) => {
      if (left(event)) release();
    };
    // A row that lost the keyboard is a row nobody is on.
    const keyboardLeave = (event: Event) => {
      if (left(event)) hide();
    };
    // Pointer and keyboard alike: a row reached with the arrows has the
    // same question to answer as a row under the pointer.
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
    // A tooltip that is up is drawn again as its row changes; the row left,
    // the clock stops.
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
      // A tooltip outlives this component otherwise: it is drawn by the
      // window's tooltip, not here.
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

  // Nothing is drawn here. That is the point of the file.
  return null;
}
