/** Where the Smart Buttons' box can stand, as things are laid out now. */

import type { SmartButtonsMeasured } from "../../model/smartButtons";
import { sameJson } from "../../model/jsonValue";
import { onResize } from "../onResize";
import { ownBox } from "../cssZoom";
import type { AgentWire } from "../../ipc/appShell";
import { agentSurfaceKey } from "../../ipc/terminal";
import { hasNoArea, type Edges } from "../../model/geometry";
import { useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";

/**
 * The composer's box. An Agent on screen may have no composer under it: not (or
 * no longer) running, so the pool has no pane for it; its pane still mounting;
 * the side questions filling the page. Then the box waits, unseen, until the
 * composer appears.
 */
function anchorOf(
  pane: HTMLElement,
  agent: AgentWire,
): HTMLElement | undefined {
  const composer = pane.querySelector<HTMLElement>(
    `[data-surface-key="${agentSurfaceKey(agent.id)}"] .conversation-composer-box`,
  );
  return composer ?? undefined;
}

/**
 * The composer's box with the panels standing on it (its goal, its loop) as
 * part of it, so the row is on top of them and never over their words.
 */
function anchorBox(anchor: HTMLElement): Edges {
  const { left, top, right, bottom } = ownBox(anchor);
  const standing = anchor
    .closest(".conversation-dock")
    ?.querySelector(".conversation-standings");
  return {
    left,
    top: Math.min(top, standing ? ownBox(standing).top : top),
    right,
    bottom,
  };
}

/**
 * The room the conversation keeps for the box over the composer (`dock.css`),
 * so that a row that wraps lies on no words either. Until the box is measured
 * (`undefined`) the stylesheet's one row stands.
 */
export function useRoom(
  own: React.RefObject<HTMLDivElement | null>,
  room: number | undefined,
): void {
  useLayoutEffect(() => {
    const pane = own.current?.parentElement;
    if (!pane || room === undefined) return;
    pane.style.setProperty("--smart-buttons-room", `${String(room)}px`);
    return () => {
      pane.style.removeProperty("--smart-buttons-room");
    };
  }, [own, room]);
}

/** `waiting`: what it stands on is not there, or has no box. */
export type SmartButtonsLook =
  | { readonly kind: "waiting" }
  | { readonly kind: "measured"; readonly measured: SmartButtonsMeasured };

/**
 * Measured, because the anchor's place is the layout's (a composer grows with
 * what is typed in it) and a CSS rule cannot say "on top of that element" from
 * outside the surface it is in.
 */
export function useMetrics(
  own: React.RefObject<HTMLDivElement | null>,
  agent: AgentWire,
  count: number,
): SmartButtonsLook | undefined {
  const [metrics, setMetrics] = useState<SmartButtonsLook>();
  // Bumped when a composer that was missing appears, to measure again.
  const [arrived, setArrived] = useState(0);
  useLayoutEffect(() => {
    const box = own.current;
    const pane = box?.parentElement;
    if (!box || !pane) {
      setMetrics(undefined);
      return;
    }
    const anchor = anchorOf(pane, agent);
    if (anchor === undefined) {
      setMetrics({ kind: "waiting" });
      const watcher = new MutationObserver(() => {
        if (anchorOf(pane, agent) !== undefined) setArrived((n) => n + 1);
      });
      watcher.observe(pane, { childList: true, subtree: true });
      return () => watcher.disconnect();
    }
    const measure = () => {
      // Set aside with its composer (the side questions have the page): no box
      // to stand on until it is resized into one.
      if (hasNoArea(anchor.getBoundingClientRect()))
        return setMetrics({ kind: "waiting" });
      const at = anchorBox(anchor);
      const paneRect = ownBox(pane);
      const boxRect = ownBox(box);
      const next: SmartButtonsMeasured = {
        pane: paneRect,
        anchor: at,
        box: { width: boxRect.width, height: boxRect.height },
      };
      // Only a change is set. The box is observed and `flushSync` lays it out
      // in the observer's own pass: an unchanged measure would still render,
      // and a render that resizes the box is the "ResizeObserver loop" notice.
      setMetrics((was) =>
        was?.kind === "measured" && sameJson(was.measured, next)
          ? was
          : { kind: "measured", measured: next },
      );
    };
    measure();
    // In the frame it is laid out in (`docs/motion.md`): set as an ordinary
    // update, the box trailed the composer's edge by up to 8px, frame after
    // frame, while a window was dragged wider.
    return onResize([pane, box, ...movers(anchor, pane)], () =>
      flushSync(measure),
    );
    // `agent` and `count`, beyond the observers: another Agent has another
    // composer, and a button coming or going changes the box's size before any
    // observer has had a frame to say so.
  }, [own, agent, count, arrived]);
  return metrics;
}

/**
 * What can move the anchor within the pane when its size changes, resized
 * itself or not: the anchor, every box it is in up to the pane, and each of
 * those boxes' neighbours. Anything drawn around the anchor is inside one of
 * them, so nothing here names what the pane holds.
 */
function movers(anchor: HTMLElement, pane: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (
    let at: HTMLElement | null = anchor;
    at !== null && at !== pane;
    at = at.parentElement
  ) {
    const parent = at.parentElement;
    const around =
      parent === null ? [at] : [...parent.children].filter(isHTMLElement);
    for (const each of around) if (!found.includes(each)) found.push(each);
  }
  return found;
}

function isHTMLElement(element: Element): element is HTMLElement {
  return element instanceof HTMLElement;
}
