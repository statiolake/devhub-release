/**
 * The API part of the Usage popup's Claude section, as a meter: the bar's
 * percentage and the words under it (`ApiUsageLineWire`, sent only while
 * `[claude] api_switch` is on). Fixed words and figures only, never a key.
 *
 *     API                        ~23%
 *     [hatched bar]
 *     ~$23.40 / $100.00 this month (DevHub)
 */

import { CREDIT_REFUSED } from "../../../model/apiKey";
import { timeLength } from "../../../model/amounts";
import type { TooltipMeterLine } from "../../tooltip/lines";
import type { ApiUsageLineWire } from "../../../ipc/usageLimits";
import { formatCost } from "../../../model/tokenFigures";
import {
  countedAtDearest,
  CREDIT_RECHECK_MS,
} from "../../../model/tokenPrices";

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

/** How the spend counts models with no price, after `join`; empty: it has none. */
function unpriced(
  line: Extract<ApiUsageLineWire, { kind: "spend" }>,
  join: string,
): string {
  return line.unpricedModels === undefined
    ? ""
    : `${join}${countedAtDearest(line.unpricedModels)}`;
}

/** Why the spend is only so far, after `join`; empty: it is whole. */
function unread(
  line: Extract<ApiUsageLineWire, { kind: "spend" }>,
  join: string,
): string {
  switch (line.unread?.kind) {
    case "reading":
      return `${join}集計中 — 終わるまで API は使わない`;
    case "failed":
      return `${join}読めない記録があり、API は使わない: ${line.unread.why}`;
    default:
      return "";
  }
}

/** The words under the API bar. */
export function apiSupplement(line: ApiUsageLineWire): string {
  switch (line.kind) {
    case "no-api-key":
      return line.register === undefined
        ? "使用不可 · API キーを読めない"
        : "使用不可 · API キーが必要";
    case "limit-zero":
      return "上限に到達 · 月間上限 $0";
    case "credit-exhausted":
      return "クレジット切れ · API が拒否";
    case "spend":
      return `今月 ~${formatCost(line.spendUsd)} / ${formatCost(line.limitUsd)}（DevHub）${(apiUsedPercent(line) ?? 0) >= 100 ? " · 上限に到達" : ""}${unpriced(line, " · ")}${unread(line, " · ")}`;
  }
}

/** The bar in words, for its title and aria label. */
export function apiExplain(line: ApiUsageLineWire): string | undefined {
  switch (line.kind) {
    case "spend":
      return `DevHub 自身が記録した今月の API 使用量 ~${formatCost(line.spendUsd)} / ${formatCost(line.limitUsd)}: このキーの DevHub での使用分だけを数え、他での使用は含まない${unpriced(line, "。")}${unread(line, "。")}`;
    case "credit-exhausted":
      return `${CREDIT_REFUSED}。${timeLength(CREDIT_RECHECK_MS)}後、リクエストが成功したとき、またはキーを登録し直した後に再試行`;
    case "no-api-key":
      return line.hint;
    default:
      return undefined;
  }
}

/** The API part as the popup's meter line. */
export function apiMeter(line: ApiUsageLineWire): TooltipMeterLine {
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
    ...(line.kind !== "no-api-key"
      ? {}
      : line.register === undefined
        ? { readAgain: true as const }
        : { register: line.register }),
  };
}
