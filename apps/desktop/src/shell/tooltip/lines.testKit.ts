/** What a row's tooltip says, as the page has it written on the row. */

import type { TooltipLine } from "./lines";

/** The lines of the tooltip `inside` is under; none if it is under none. */
export function tooltipLinesOf(
  inside: Element | null | undefined,
): readonly TooltipLine[] {
  const row = inside?.closest("[data-tooltip-lines]");
  return JSON.parse(
    row?.getAttribute("data-tooltip-lines") ?? "[]",
  ) as TooltipLine[];
}
