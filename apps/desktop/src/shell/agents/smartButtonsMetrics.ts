/**
 * Where the Smart Buttons' box can stand: the pane, the composer it is
 * anchored to and its own size, as they are laid out now.
 */

import type { AgentWire } from "../../ipc/appShell";
import type { Edges, Size } from "../../model/geometry";
import { useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";

/**
 * What the box is anchored to: the composer's box. There are moments with an
 * Agent on screen and no composer under it — the Agent not (or no longer)
 * running, so the pool has no pane for it; a pane still mounting; the side
 * questions filling the page — and then
 * there is nothing to stand on: `undefined`, and the box waits, unseen, until
 * the composer appears.
 */
function anchorOf(
  pane: HTMLElement,
  agent: AgentWire,
): HTMLElement | undefined {
  const composer = pane.querySelector<HTMLElement>(
    `[data-surface-key="agent:${agent.id}"] .conversation-composer-box`,
  );
  return composer ?? undefined;
}

/**
 * The anchor's place: the composer's box, with the panels standing on it (its
 * goal, its loop) as part of it, so the row is on top of them and never over
 * their words.
 */
function anchorBox(anchor: HTMLElement): Edges {
  const { left, top, right, bottom } = anchor.getBoundingClientRect();
  const standing = anchor
    .closest(".conversation-dock")
    ?.querySelector(".conversation-standings");
  return {
    left,
    top: Math.min(top, standing?.getBoundingClientRect().top ?? top),
    right,
    bottom,
  };
}

/**
 * The room the conversation keeps for the box over the composer (`dock.css`):
 * `room` pixels, so that a row that wraps lies on no words either. Until the
 * box is measured (`undefined`) the stylesheet's one row stands.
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

interface Metrics {
  readonly pane: Edges & Size;
  readonly anchor: Edges;
  readonly box: Size;
}

/**
 * The pane's place and size, the anchor's, and the box's, kept current.
 *
 * Measured, because the anchor's place is the layout's — a composer that
 * grows with what is typed in it — and a CSS
 * rule cannot say "on top of that element" from outside the surface it is in.
 * Its place, not only its size: what is drawn below or beside it (its
 * background tasks opened) moves it without resizing it, so every box whose size can move it is
 * watched (`movers`).
 */
export function useMetrics(
  own: React.RefObject<HTMLDivElement | null>,
  agent: AgentWire,
  count: number,
): Metrics | "waiting" | undefined {
  const [metrics, setMetrics] = useState<Metrics | "waiting">();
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
      // Nothing to stand on yet: wait, hidden, for the composer to mount.
      setMetrics("waiting");
      const watcher = new MutationObserver(() => {
        if (anchorOf(pane, agent) !== undefined) setArrived((n) => n + 1);
      });
      watcher.observe(pane, { childList: true, subtree: true });
      return () => watcher.disconnect();
    }
    const measure = () => {
      // Set aside with its composer (the side questions have the page): it has
      // no box to stand on, until it is resized into one.
      const at = anchorBox(anchor);
      if (at.left === at.right && at.top === at.bottom)
        return setMetrics("waiting");
      const paneRect = pane.getBoundingClientRect();
      const boxRect = box.getBoundingClientRect();
      const next: Metrics = {
        pane: paneRect,
        anchor: at,
        box: { width: boxRect.width, height: boxRect.height },
      };
      // Only a change is set. The box is observed and `flushSync` lays it out
      // in the observer's own pass: an unchanged measure would still render,
      // and a render that resizes the box is the "ResizeObserver loop" notice.
      setMetrics((was) =>
        was !== undefined &&
        was !== "waiting" &&
        JSON.stringify(was) === JSON.stringify(next)
          ? was
          : next,
      );
    };
    measure();
    // A resize is answered in the frame it is laid out in: set as an
    // ordinary update, the box was placed a frame after the composer moved,
    // and while a window was dragged wider it trailed the composer's edge by
    // up to 8px, frame after frame (docs/motion.md).
    const observer = new ResizeObserver(() => flushSync(measure));
    for (const each of [pane, box, ...movers(anchor, pane)]) {
      observer.observe(each);
    }
    return () => observer.disconnect();
    // `agent` and `count`, beyond the observers: another Agent has another
    // composer, and a button coming or going changes the box's size before any
    // observer has had a frame to say so.
  }, [own, agent, count, arrived]);
  return metrics;
}

/**
 * What can move the anchor within the pane when its size changes: the anchor,
 * every box it is in up to the pane, and each of those boxes' neighbours.
 * Anything drawn around the anchor, whatever it is, is inside one of them,
 * so it grows or shrinks one of them as it comes, goes or changes — the
 * pane's layout is the one rule, and nothing here names what it holds.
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
