import { clamp } from "./clamp.js";
/** How wide the Sidebar may be, and is until it is dragged, in CSS pixels. */
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 400;
export const SIDEBAR_DEFAULT_WIDTH = 248;

/** Whether a Sidebar may be `width` wide. */
export function isSidebarWidth(width: number): boolean {
  return width >= SIDEBAR_MIN_WIDTH && width <= SIDEBAR_MAX_WIDTH;
}

/** Keep pointer updates bounded before they cross the intent seam. */
export function clampSidebarWidth(width: number): number {
  return clamp(Math.round(width), SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH);
}
