/**
 * The API part of the Usage popup's Claude section, as a meter: the bar's
 * percentage and the words under it (`ApiUsageLineWire`, sent only while
 * `[claude] api_switch` is on). Fixed words and figures only, never a key.
 *
 *     API                        ~23%
 *     [hatched bar]
 *     ~$23.40 / $100 this month (DevHub)
 */

import type {
  ApiUsageLineWire,
  TooltipMeterLineWire,
} from "../../../ipc/contract";

function usd(value: number): string {
  return Number.isInteger(value) ? `$${String(value)}` : `$${value.toFixed(2)}`;
}

/**
 * How much of the monthly limit is used: DevHub's tracked spend / limit.
 * Undefined when there is nothing to measure.
 */
export function apiUsedPercent(line: ApiUsageLineWire): number | undefined {
  // A limit of $0 is a limit reached, and an API with no credit left is out:
  // the bar is full, in the danger ink.
  if (line.kind === "limit-zero" || line.kind === "credit-exhausted")
    return 100;
  if (line.kind !== "spend" || !(line.limitUsd > 0)) return undefined;
  return (line.spendUsd / line.limitUsd) * 100;
}

/** The words under the API bar. */
export function apiSupplement(line: ApiUsageLineWire): string {
  switch (line.kind) {
    case "no-api-key":
      return "unavailable · requires API key";
    case "limit-zero":
      return "limit reached · monthly limit $0";
    case "credit-exhausted":
      return "credit exhausted · API refused";
    case "spend":
      return `~$${line.spendUsd.toFixed(2)} / ${usd(line.limitUsd)} this month (DevHub)${
        (apiUsedPercent(line) ?? 0) >= 100 ? " · limit reached" : ""
      }`;
  }
}

/** The bar in words, for its title and aria label. */
export function apiExplain(line: ApiUsageLineWire): string | undefined {
  switch (line.kind) {
    case "spend":
      return `DevHub's own tracking of its API use this month, ~$${line.spendUsd.toFixed(2)} of ${usd(line.limitUsd)}: only DevHub's use of the key is counted, not use elsewhere`;
    case "credit-exhausted":
      return "The API refused a request: the organization's credit balance is too low. DevHub tries again after 6 hours, once a request succeeds, or after secrets set";
    default:
      return undefined;
  }
}

/** The API part as the popup's meter line. */
export function apiMeter(line: ApiUsageLineWire): TooltipMeterLineWire {
  const used = apiUsedPercent(line);
  const explain = apiExplain(line);
  return {
    kind: "meter",
    label: "API",
    ...(used === undefined ? {} : { usedPercent: used }),
    note: apiSupplement(line),
    // DevHub's own tracking is an estimate: hatched, `~`.
    ...(line.kind === "spend" ? { estimate: true as const } : {}),
    ...(explain === undefined ? {} : { explain }),
    ...(line.kind === "no-api-key" ? { register: line.register } : {}),
  };
}
