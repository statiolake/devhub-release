/**
 * The Tokens table as it is drawn: its columns per view, sorted by the
 * chosen one, with what is folded left out.
 *
 * Pure, so the order and the folding are tested without a page.
 */

import { tokenCount } from "../model/amounts";
import { reportText } from "../model/tokenReportWords";
import { CACHE_WRITE_1H, CACHE_WRITE_5M } from "../model/tokenPrices";
import type { TokenRowWire, TokenTotalsWire } from "../ipc/tokenUsage";
import type { TokenView } from "../model/tokenGroupings";
import { formatCost, formatRate, pricedFigure } from "../model/tokenFigures";

export type TokenColumnKey =
  | "input"
  | "cacheRead"
  | "cacheWrite"
  | "output"
  | "total"
  | "weightedInput"
  | "hitRate"
  | "cost";

export interface TokenColumn {
  readonly key: TokenColumnKey;
  readonly label: string;
  /** What the heading's tooltip says the column is. */
  readonly title: string;
  readonly value: (totals: TokenTotalsWire) => number;
  readonly text: (totals: TokenTotalsWire) => string;
}

const cacheWrite = (t: TokenTotalsWire) => t.cacheWrite5m + t.cacheWrite1h;

/** A priced figure as the page writes it: no price, or a part marked `+`. */
export const priced = (t: TokenTotalsWire, figure: string) =>
  pricedFigure(t, figure, "価格なし");

/** What the priced figures of `t` leave out, and why; undefined: nothing. */
export function unpricedWords(t: TokenTotalsWire): string | undefined {
  return t.unpricedTokens === 0
    ? undefined
    : `DevHub の価格表に価格がない ${t.unpricedModels.join("、")} の ${tokenCount(t.unpricedTokens)} トークンは、費用と重み付き入力に含まない`;
}

export const TOKEN_COLUMNS: Readonly<
  Record<TokenView, readonly TokenColumn[]>
> = {
  raw: [
    {
      key: "input",
      label: "入力",
      title: "キャッシュから読み取りも書き込みもしなかった入力",
      value: (t) => t.input,
      text: (t) => tokenCount(t.input),
    },
    {
      key: "cacheRead",
      label: "キャッシュ読み取り",
      title: "Prompt cache から読み取った入力",
      value: (t) => t.cacheRead,
      text: (t) => tokenCount(t.cacheRead),
    },
    {
      key: "cacheWrite",
      label: "キャッシュ書き込み",
      title: "Prompt cache に書き込んだ入力（5 分と 1 時間）",
      value: cacheWrite,
      text: (t) => tokenCount(cacheWrite(t)),
    },
    {
      key: "output",
      label: "出力",
      title: "生成したトークン",
      value: (t) => t.output,
      text: (t) => tokenCount(t.output),
    },
    {
      key: "total",
      label: "合計",
      title: "キャッシュを含む処理済みのすべての入力と出力",
      value: (t) => t.total,
      text: (t) => tokenCount(t.total),
    },
  ],
  weighted: [
    {
      key: "weightedInput",
      label: "重み付き入力",
      title: `基本入力価格に換算した入力トークン: キャッシュ読み取りはモデルの読み取り価格、書き込みは ${String(CACHE_WRITE_5M)} 倍（5 分）と ${String(CACHE_WRITE_1H)} 倍（1 時間）`,
      value: (t) => t.weightedInput,
      text: (t) => priced(t, tokenCount(t.weightedInput)),
    },
    {
      key: "output",
      label: "出力",
      title: "生成したトークン",
      value: (t) => t.output,
      text: (t) => tokenCount(t.output),
    },
    {
      key: "hitRate",
      label: "ヒット率",
      title: "全入力のうちキャッシュ読み取りの割合",
      value: (t) => t.hitRate ?? -1,
      text: (t) => formatRate(t.hitRate),
    },
    {
      key: "cost",
      label: "見積もり費用",
      title:
        "Anthropic の API 定価での見積もり。Claude プランではこの額は請求されない。",
      value: (t) => t.cost,
      text: (t) => priced(t, formatCost(t.cost)),
    },
  ],
};

/** Each view's column a table is first sorted by. */
export const DEFAULT_SORT: Readonly<Record<TokenView, TokenColumnKey>> = {
  raw: "total",
  weighted: "cost",
};

export interface TokenSort {
  readonly key: TokenColumnKey;
  readonly ascending: boolean;
}

export function columnOf(view: TokenView, key: TokenColumnKey): TokenColumn {
  return (
    TOKEN_COLUMNS[view].find((column) => column.key === key) ??
    TOKEN_COLUMNS[view].find((column) => column.key === DEFAULT_SORT[view])!
  );
}

export function sortTokenRows(
  rows: readonly TokenRowWire[],
  view: TokenView,
  sort: TokenSort,
): TokenRowWire[] {
  const value = columnOf(view, sort.key).value;
  return [...rows].sort(
    (a, b) =>
      (sort.ascending ? 1 : -1) * (value(a.totals) - value(b.totals)) ||
      b.totals.total - a.totals.total ||
      reportText(a.label, "ja").localeCompare(reportText(b.label, "ja")),
  );
}

/** The parts of the input, in the order the summary's bar lays them. */
export const INPUT_PARTS = [
  { key: "input", label: "キャッシュなし" },
  { key: "cacheRead", label: "キャッシュ読み取り" },
  { key: "cacheWrite5m", label: "キャッシュ書き込み 5 分" },
  { key: "cacheWrite1h", label: "キャッシュ書き込み 1 時間" },
] as const;

export type InputPartKey = (typeof INPUT_PARTS)[number]["key"];

export interface InputPart {
  readonly key: InputPartKey;
  readonly label: string;
  /** Tokens without cache; tokens at base input price cache-aware. */
  readonly amount: number;
  /** Of the bar's whole, 0–1. */
  readonly share: number;
}

/**
 * The bar of where the input went, in the view: raw tokens of all the input
 * processed without cache; cache-aware, each part's contribution to the
 * weighted input (reads at each request's own read price, writes ×1.25, ×2).
 */
export function inputParts(
  totals: TokenTotalsWire,
  view: TokenView,
): InputPart[] {
  const of = view === "raw" ? totals : totals.weightedParts;
  const whole = INPUT_PARTS.reduce((sum, part) => sum + of[part.key], 0);
  return INPUT_PARTS.map((part) => ({
    key: part.key,
    label: part.label,
    amount: of[part.key],
    share: whole > 0 ? of[part.key] / whole : 0,
  }));
}
