import { clamp } from "./clamp.js";
/** In CSS pixels. */
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 400;
export const SIDEBAR_DEFAULT_WIDTH = 248;

export function isSidebarWidth(width: number): boolean {
  return width >= SIDEBAR_MIN_WIDTH && width <= SIDEBAR_MAX_WIDTH;
}

export function clampSidebarWidth(width: number): number {
  return clamp(Math.round(width), SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH);
}
