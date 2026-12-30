/**
 * The API part of the Usage popup's Claude section, as a meter
 * (`docs/claude-billing.md`, "API spend in the Usage popup").
 */

import { CREDIT_REFUSED, DEVHUB_USE_ONLY } from "../../../model/apiKey";
import { timeLength } from "../../../model/amounts";
import type { TooltipMeterLine } from "../../tooltip/lines";
import type { ApiUsageLineWire } from "../../../ipc/usageLimits";
import { formatCost } from "../../../model/tokenFigures";
import {
  countedAtDearest,
  CREDIT_RECHECK_MS,
} from "../../../model/tokenPrices";

/** Undefined when there is nothing to measure. */
export function apiUsedPercent(line: ApiUsageLineWire): number | undefined {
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

export function apiSupplement(line: ApiUsageLineWire): string {
  switch (line.kind) {
    case "no-api-key":
      return line.remedy.kind === "hint"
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
      return `DevHub 自身が記録した今月の API 使用量 ~${formatCost(line.spendUsd)} / ${formatCost(line.limitUsd)}: このキーの ${DEVHUB_USE_ONLY}、他での使用は含まない${unpriced(line, "。")}${unread(line, "。")}`;
    case "credit-exhausted":
      return `${CREDIT_REFUSED}。${timeLength(CREDIT_RECHECK_MS)}後、リクエストが成功したとき、またはキーを登録し直した後に再試行`;
    case "no-api-key":
      return line.remedy.kind === "hint" ? line.remedy.words : undefined;
    default:
      return undefined;
  }
}

export function apiMeter(line: ApiUsageLineWire): TooltipMeterLine {
  const used = apiUsedPercent(line);
  const explain = apiExplain(line);
  return {
    kind: "meter",
    label: "API",
    ...(used === undefined ? {} : { usedPercent: used }),
    note: apiSupplement(line),
    // Hatched, `~`.
    ...(line.kind === "spend" ? { estimate: true as const } : {}),
    ...(explain === undefined ? {} : { explain }),
    ...(line.kind !== "no-api-key"
      ? {}
      : line.remedy.kind === "hint"
        ? { readAgain: true as const }
        : { register: line.remedy.at }),
  };
}
