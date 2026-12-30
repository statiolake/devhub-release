/**
 * The one tooltip the window shows: a Sidebar row's facts, beside the row.
 *
 * The row and the box are drawn in the same document, so this is page state.
 * The floating Sidebar asks it too: a pointer on the box a row raised is still
 * the Sidebar's (`sidebarOverlayHolds`).
 */

import { Listeners } from "../../model/listeners";
import type { TooltipLine } from "./lines";
import {
  type LayoutRect,
  type Size,
  hasNoArea,
  sameSize,
} from "../../model/geometry";
import type { TooltipPlacement } from "../../model/windowLayout";
import { SETTLED_MS } from "../../model/hand";

export interface TooltipRequest {
  readonly lines: readonly TooltipLine[];
  readonly anchor: LayoutRect;
}

/**
 * How long a row's tooltip stays once the pointer has left the row: long enough
 * to reach the box, which holds links.
 */
export const RELEASE_GRACE_MS = SETTLED_MS;

type Listener = () => void;

let request: TooltipRequest | undefined;
const NOT_DRAWN: Size = { width: 0, height: 0 };
let size = NOT_DRAWN;
/**
 * Made once per change: a store read by `useSyncExternalStore` must answer the
 * same object until it changes.
 */
let placement: TooltipPlacement | undefined;
let releasing: ReturnType<typeof setTimeout> | undefined;
let pointerInside = false;
const listeners = new Listeners<Listener>();

function changed(): void {
  placement =
    request !== undefined && !hasNoArea(size)
      ? { anchor: request.anchor, size }
      : undefined;
  listeners.tell();
}

function settle(): void {
  if (releasing === undefined) return;
  clearTimeout(releasing);
  releasing = undefined;
}

export function showTooltip(next: TooltipRequest): void {
  settle();
  request = next;
  changed();
}

/**
 * The pointer left the row, which is not the same as the tooltip being over
 * (`RowTooltip.tsx` says why).
 */
export function releaseTooltip(): void {
  if (request === undefined || pointerInside || releasing !== undefined) return;
  releasing = setTimeout(() => {
    releasing = undefined;
    if (pointerInside) return;
    hideTooltip();
  }, RELEASE_GRACE_MS);
}

export function tooltipPointerIs(inside: boolean): void {
  pointerInside = inside;
  if (inside) {
    settle();
    return;
  }
  hideTooltip();
}

/** Now, with no grace. */
export function hideTooltip(): void {
  settle();
  pointerInside = false;
  if (request === undefined) return;
  request = undefined;
  size = NOT_DRAWN;
  changed();
}

export function setTooltipSize(next: Size): void {
  const whole = {
    width: upToWhole(next.width),
    height: upToWhole(next.height),
  };
  if (sameSize(whole, size)) return;
  size = whole;
  changed();
}

export function tooltipRequest(): TooltipRequest | undefined {
  return request;
}

export function tooltipPlacement(): TooltipPlacement | undefined {
  return placement;
}

export function watchTooltip(listener: Listener): () => void {
  return listeners.add(listener);
}

export function resetTooltipForTests(): void {
  hideTooltip();
  listeners.clear();
}

function upToWhole(value: number): number {
  if (!(value > 0)) return 0;
  return Math.ceil(value - 1e-6);
}
