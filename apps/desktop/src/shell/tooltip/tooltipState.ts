/**
 * The one tooltip the window shows: a Sidebar row's facts, beside the row.
 *
 * The row and the box are drawn in the same document, so this is page
 * state: the row says what to show and where it is (`show`), the box says
 * how big it came out (`setSize`) and whether the pointer is on it
 * (`pointerIs`), and `placement` is what `tooltipRect` places
 * (`model/windowLayout.ts`). The floating Sidebar asks it too: a pointer on
 * the box a row raised is still the Sidebar's (`sidebarOverlayHolds`).
 */

import type { TooltipLineWire } from "../../ipc/contract";
import type {
  LayoutRect,
  LayoutSize,
  TooltipPlacement,
} from "../../model/windowLayout";

export interface TooltipRequest {
  readonly lines: readonly TooltipLineWire[];
  /** The row's rectangle, in the window's coordinates. */
  readonly anchor: LayoutRect;
}

/**
 * How long a row's tooltip stays once the pointer has left the row: long
 * enough to reach the box, which holds links (`release`).
 */
export const RELEASE_GRACE_MS = 150;

type Listener = () => void;

let request: TooltipRequest | undefined;
let size: LayoutSize = { width: 0, height: 0 };
/**
 * What `tooltipPlacement` answers, made once per change: a store read by
 * `useSyncExternalStore` must answer the same object until it changes.
 */
let placement: TooltipPlacement | undefined;
let releasing: ReturnType<typeof setTimeout> | undefined;
let pointerInside = false;
const listeners = new Set<Listener>();

function changed(): void {
  placement =
    request !== undefined && size.width > 0 && size.height > 0
      ? { anchor: request.anchor, size }
      : undefined;
  for (const listener of [...listeners]) listener();
}

function settle(): void {
  if (releasing === undefined) return;
  clearTimeout(releasing);
  releasing = undefined;
}

/** Put this row's facts up, replacing whatever was up. */
export function showTooltip(next: TooltipRequest): void {
  // A tooltip arriving settles any grace that was running: the pointer is
  // on a row, which answers "did it leave for the box?".
  settle();
  request = next;
  changed();
}

/**
 * The pointer left the row, which is not the same as the tooltip being
 * over: the box may be what it left for. Held for a grace, and hidden then
 * unless the pointer arrived on the box.
 */
export function releaseTooltip(): void {
  if (request === undefined || pointerInside || releasing !== undefined) return;
  releasing = setTimeout(() => {
    releasing = undefined;
    if (pointerInside) return;
    hideTooltip();
  }, RELEASE_GRACE_MS);
}

/** The pointer arrived on the box, or left it (which hides it). */
export function tooltipPointerIs(inside: boolean): void {
  pointerInside = inside;
  if (inside) {
    settle();
    return;
  }
  hideTooltip();
}

/** Take it down now: a scroll, a resize, the keyboard leaving a row. */
export function hideTooltip(): void {
  settle();
  pointerInside = false;
  if (request === undefined) return;
  request = undefined;
  size = { width: 0, height: 0 };
  changed();
}

/** The box's drawn size, in the window's pixels, whole. */
export function setTooltipSize(next: LayoutSize): void {
  const whole = {
    width: upToWhole(next.width),
    height: upToWhole(next.height),
  };
  if (whole.width === size.width && whole.height === size.height) return;
  size = whole;
  changed();
}

/** What is up, if anything. */
export function tooltipRequest(): TooltipRequest | undefined {
  return request;
}

/** Where `tooltipRect` places the box: once it has been measured. */
export function tooltipPlacement(): TooltipPlacement | undefined {
  return placement;
}

/** Told on every change; answers its own removal. */
export function watchTooltip(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tests only: nothing up, nobody listening. */
export function resetTooltipForTests(): void {
  hideTooltip();
  listeners.clear();
}

function upToWhole(value: number): number {
  if (!(value > 0)) return 0;
  return Math.ceil(value - 1e-6);
}
