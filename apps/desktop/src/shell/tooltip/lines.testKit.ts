import type { TooltipLine } from "./lines";

/** None if it is under no tooltip. */
export function tooltipLinesOf(
  inside: Element | null | undefined,
): readonly TooltipLine[] {
  const row = inside?.closest("[data-tooltip-lines]");
  return JSON.parse(
    row?.getAttribute("data-tooltip-lines") ?? "[]",
  ) as TooltipLine[];
}
