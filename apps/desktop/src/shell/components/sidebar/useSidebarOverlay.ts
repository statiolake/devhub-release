/**
 * Compact mode's floating Sidebar: the rail, grown to the full width over the
 * content while the pointer is on it.
 *
 * # What it is
 *
 * A browser's vertical tab bar (Edge, Arc, Firefox): the strip stays a strip,
 * and while the pointer is on it the bar slides out to its full width over the
 * page and back when the pointer leaves. The page under it never moves. Here
 * the strip is the rail, and the card is the rail *itself* growing to the right
 * (`sidebarPage.css`).
 *
 * # Who does what
 *
 * This hook owns *when*. *Where* is the window's layout: told that the
 * overlay is up (`previewLayout({ sidebarOverlay })`), the document widens
 * the Sidebar's region to the card and its shadow, over the content, and
 * leaves every other region's rectangle alone (`windowLayout.sidebarRect`).
 *
 * # The rules
 *
 * - **Opens at once** on the pointer moving on the rail, and grows out of it
 *   (`openMs`). No rest delay: a rail that waits is a rail that feels stuck.
 * - **Closes after a grace** (`CLOSE_GRACE_MS`) once the cursor is off the
 *   card *and* off its tooltip, and retracts the way it grew (`closeMs`).
 *   Coming back inside the grace, or while it retracts, keeps it: turned
 *   round, either way, it goes on from where it is drawn (`sidebarRail.css`,
 *   `--sidebar-fold`).
 * - **A window in the back keeps it.** Nothing is decided while DevHub is not
 *   in front: the card waits, and the first check after it comes back decides.
 * - **The keyboard keeps it.** Focus in it that came from the keyboard holds
 *   it open with the pointer gone; Escape closes it.
 * - **A choice closes it.** A row clicked does what a row does, and the card
 *   goes, the way a browser's does after a tab is picked. It does not come
 *   back under a pointer that has not left — see `Suppression`.
 * - **A press outside the card closes it at once.** The region is the card
 *   plus the room its shadow is drawn in, and that room takes the pointer like
 *   any other pixel of the region; it must not hold the card open or eat a second
 *   click.
 * - **A drag holds it.** HTML drag reports no pointer moves, so the overlay
 *   follows `dragover` instead and decides when the drop lands.
 * - **It lands.** Compact mode turned off while the card is up: the card is
 *   already where the docked column goes, so it stays; the content moves
 *   over once, the shadow fades (`landMs`), and the region becomes a column.
 */

import { isLeaving } from "../shell/leavesBy";
import { isWithin, staysIn } from "../../window/focusAt";
import { useOutsidePress } from "../../window/outsidePress";
import { type Point, samePoint } from "../../../model/geometry";
import { previewLayout, sidebarPointer } from "../../window/arrangement";
import { hideTooltip } from "../../tooltip/tooltipState";
import { motionMs } from "../../motion";
import { useCallback, useEffect, useRef, useState } from "react";
import { SETTLED_MS } from "../../../model/hand";
import { isModifierEvent } from "../../../model/vimKeys";

/**
 * How long the cursor may be off the card before it goes.
 *
 * Long enough to forgive an overshoot of the card's edge and a pass through
 * the room its shadow is in; short enough that leaving reads as leaving. It is
 * also how often it is asked again while the answer is "not yet" — the
 * cursor is on the tooltip, or the window is in the back.
 */
export const CLOSE_GRACE_MS = SETTLED_MS;

const openMs = () => motionMs("--motion-base");

const closeMs = () => motionMs("--motion-exit");

const landMs = () => motionMs("--motion-base");

export type OverlayPhase =
  /** The rail, or the docked column: nothing floats. */
  | "closed"
  | "open"
  /** Retracting into the rail; the region is still the card's until it has. */
  | "closing"
  /** Compact mode went off under it; it is the docked column now. */
  | "landing";

/**
 * Why the rail may not open the card for now.
 *
 * - `move`: compact mode was just turned on with the pointer resting on what
 *   is now the rail. A pointer that has not moved has not asked for anything;
 *   Chromium also sends a move for a pointer that only had the page laid out
 *   under it, at the same place.
 * - `leave`: the card was just closed under the pointer — a row chosen,
 *   Escape. It comes back when the pointer has left and come back, not on
 *   the next pixel it moves.
 */
type Suppression =
  | (Point & { readonly until: "move" })
  | { readonly until: "leave" };

/**
 * The Agents' tree as the Sidebar grows out of the rail and back
 * (`sidebarRail.css`, "The tree growing in"). Absent is a Sidebar that is
 * simply there, which never moves.
 */
export type TreeMotion = "growing" | "shrinking";

export interface SidebarOverlay {
  readonly phase: OverlayPhase;
  readonly tree: TreeMotion | undefined;
  /**
   * Counts every time the card opened or closed, read at the moment it is
   * asked. The tooltips ask it: a row the pointer arrived on as the card
   * opened is a row the card is about to show in full, and a sentence about it
   * beside the card is the rail's tooltip doubled up with the overlay.
   */
  readonly generation: () => number;
  readonly dismiss: () => void;
  readonly paneHandlers: {
    readonly onPointerMove: (event: React.PointerEvent) => void;
    readonly onPointerEnter: () => void;
    readonly onPointerLeave: () => void;
  };
}

/**
 * @param collapsed compact mode, as the model has it.
 * @param pane the Sidebar's own element: the card, when it floats.
 * @param holding a row is in the air (`useReorder`), so nothing may close it.
 */
export function useSidebarOverlay(
  collapsed: boolean,
  pane: React.RefObject<HTMLElement | null>,
  holding: boolean,
): SidebarOverlay {
  const [phase, setPhaseState] = useState<OverlayPhase>("closed");
  const [tree, setTree] = useState<TreeMotion | undefined>(undefined);
  const treeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const growTree = useCallback(() => {
    if (treeTimer.current !== undefined) clearTimeout(treeTimer.current);
    setTree("growing");
    treeTimer.current = setTimeout(() => {
      treeTimer.current = undefined;
      setTree(undefined);
    }, openMs());
  }, []);
  const settleTree = useCallback((next: TreeMotion | undefined) => {
    if (treeTimer.current !== undefined) clearTimeout(treeTimer.current);
    treeTimer.current = undefined;
    setTree(next);
  }, []);
  const phaseRef = useRef<OverlayPhase>("closed");
  const generationRef = useRef(0);
  const collapsedRef = useRef(collapsed);
  const holdingRef = useRef(holding);
  holdingRef.current = holding;

  const lastPointer = useRef<Point | undefined>(undefined);
  const pointerInside = useRef(false);
  /** Whether the last thing the person did here was a key rather than the pointer. */
  const keyboardMode = useRef(false);
  const suppression = useRef<Suppression | undefined>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  /** The retract or the landing running out. */
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  const setPhase = useCallback(
    (next: OverlayPhase) => {
      const was = phaseRef.current;
      if (was === next) return;
      phaseRef.current = next;
      // Opening and closing are what a tooltip has to know about; retracting
      // and coming back out of a retract are one opening.
      if (next === "closed" || (next === "open" && was === "closed")) {
        generationRef.current += 1;
      }
      setPhaseState(next);
      // Out of the rail, the tree grows in with the width; back into it, it
      // folds away with the retract. Landing is already the docked column: a
      // tree still growing in as it lands goes on, and one at rest stays.
      if (next === "open") growTree();
      else if (next !== "landing")
        settleTree(next === "closing" ? "shrinking" : undefined);
      if (next === "open" && was === "closing") return;
      // Whatever tooltip was up is about a row that just changed shape under
      // it; the next one is asked for by the row the pointer goes to next.
      hideTooltip();
      const floating = next !== "closed";
      if (floating !== (was !== "closed")) {
        previewLayout({ sidebarOverlay: floating });
      }
    },
    [growTree, settleTree],
  );

  const clearTimer = (
    timer: React.MutableRefObject<ReturnType<typeof setTimeout> | undefined>,
  ) => {
    if (timer.current === undefined) return;
    clearTimeout(timer.current);
    timer.current = undefined;
  };

  const cancelClose = useCallback(() => {
    clearTimer(closeTimer);
  }, []);

  const keyboardInside = useCallback((): boolean => {
    const element = pane.current;
    return (
      keyboardMode.current &&
      element !== null &&
      element.contains(element.ownerDocument.activeElement)
    );
  }, [pane]);

  const retract = useCallback(() => {
    cancelClose();
    if (phaseRef.current !== "open") return;
    setPhase("closing");
    clearTimer(settleTimer);
    settleTimer.current = setTimeout(() => {
      settleTimer.current = undefined;
      if (phaseRef.current === "closing") setPhase("closed");
    }, closeMs());
  }, [cancelClose, setPhase]);

  const closeNow = useCallback(() => {
    cancelClose();
    clearTimer(settleTimer);
    if (phaseRef.current === "open" || phaseRef.current === "closing") {
      setPhase("closed");
    }
  }, [cancelClose, setPhase]);

  const scheduleClose = useCallback(() => {
    if (phaseRef.current !== "open") return;
    cancelClose();
    const check = () => {
      closeTimer.current = setTimeout(() => {
        closeTimer.current = undefined;
        if (phaseRef.current !== "open") return;
        if (pointerInside.current || holdingRef.current || keyboardInside()) {
          return;
        }
        const where = sidebarPointer();
        if (where.inside || !where.active) {
          check();
          return;
        }
        retract();
      }, CLOSE_GRACE_MS);
    };
    check();
  }, [cancelClose, keyboardInside, retract]);

  const dismiss = useCallback(() => {
    if (phaseRef.current !== "open") return;
    suppression.current = { until: "leave" };
    retract();
  }, [retract]);

  useEffect(() => {
    const was = collapsedRef.current;
    collapsedRef.current = collapsed;
    if (was === collapsed) return;
    cancelClose();
    clearTimer(settleTimer);
    if (collapsed) {
      // A card still landing is a rail again.
      const at = lastPointer.current;
      suppression.current =
        at === undefined ? undefined : { until: "move", ...at };
      if (phaseRef.current === "landing") setPhase("closed");
      return;
    }
    suppression.current = undefined;
    if (phaseRef.current === "closing") setPhase("closed");
    // The docked column out of the rail with no overlay in between.
    if (phaseRef.current === "closed") {
      growTree();
      return;
    }
    if (phaseRef.current !== "open") return;
    setPhase("landing");
    settleTimer.current = setTimeout(() => {
      settleTimer.current = undefined;
      if (phaseRef.current === "landing") setPhase("closed");
    }, landMs());
  }, [cancelClose, collapsed, growTree, setPhase]);

  useEffect(() => {
    if (holding) {
      cancelClose();
      return;
    }
    if (!pointerInside.current) scheduleClose();
  }, [cancelClose, holding, scheduleClose]);

  const onPointerMove = useCallback(
    (event: React.PointerEvent) => {
      const at = { x: event.clientX, y: event.clientY };
      lastPointer.current = at;
      pointerInside.current = true;
      keyboardMode.current = false;
      if (!collapsedRef.current) return;
      cancelClose();
      const held = suppression.current;
      if (held !== undefined) {
        if (held.until === "leave") return;
        if (samePoint(held, at)) return;
        suppression.current = undefined;
      }
      if (phaseRef.current === "closed" || phaseRef.current === "closing") {
        clearTimer(settleTimer);
        setPhase("open");
      }
    },
    [cancelClose, setPhase],
  );

  const onPointerEnter = useCallback(() => {
    pointerInside.current = true;
    cancelClose();
  }, [cancelClose]);

  const onPointerLeave = useCallback(() => {
    pointerInside.current = false;
    if (suppression.current?.until === "leave") suppression.current = undefined;
    scheduleClose();
  }, [scheduleClose]);

  useOutsidePress(true, closeNow, [pane]);

  useEffect(() => {
    const document = pane.current?.ownerDocument;
    if (!document) return;
    const pointerDown = () => {
      keyboardMode.current = false;
    };
    const keyDown = (event: KeyboardEvent) => {
      if (isLeaving(event) || isModifierEvent(event)) return;
      keyboardMode.current = true;
      cancelClose();
    };
    const focusOut = (event: FocusEvent) => {
      const element = pane.current;
      if (!element) return;
      if (staysIn(element, event)) return;
      if (!pointerInside.current) scheduleClose();
    };
    const dragOver = (event: DragEvent) => {
      pointerInside.current = isWithin(pane.current, event.target);
    };
    document.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("keydown", keyDown, true);
    document.addEventListener("focusout", focusOut);
    document.addEventListener("dragover", dragOver, true);
    return () => {
      document.removeEventListener("pointerdown", pointerDown, true);
      document.removeEventListener("keydown", keyDown, true);
      document.removeEventListener("focusout", focusOut);
      document.removeEventListener("dragover", dragOver, true);
    };
  }, [cancelClose, pane, scheduleClose]);

  // Nothing outlives the page: a card left floating by a page that has gone
  // would be a region over the workbench nobody draws.
  useEffect(
    () => () => {
      clearTimer(closeTimer);
      clearTimer(settleTimer);
      clearTimer(treeTimer);
      if (phaseRef.current !== "closed") {
        previewLayout({ sidebarOverlay: false });
      }
    },
    [],
  );

  const generation = useCallback(() => generationRef.current, []);

  return {
    phase,
    tree,
    generation,
    dismiss,
    paneHandlers: { onPointerMove, onPointerEnter, onPointerLeave },
  };
}
