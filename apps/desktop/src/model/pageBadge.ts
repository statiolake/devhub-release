/** What an extension's page wears on its tab (`page.setBadge`, `docs/extensions.md`). */

import { countOnMark } from "./amounts.js";
import { lineTo } from "./cutText.js";

/** More would take the tab from the page's name. */
export const BADGE_CHARS = 8;

/** Undefined: no badge. */
export function badgeText(badge: number | string): string | undefined {
  if (typeof badge === "number") return countOnMark(badge);
  return lineTo(badge, BADGE_CHARS) || undefined;
}
