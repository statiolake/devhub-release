/**
 * The Tokens table as it is drawn: its columns per view, sorted by the
 * chosen one, with what is folded left out.
 *
 * Pure, so the order and the folding are tested without a page.
 */

import { byName } from "../model/nameOrder";
import type { TokenTotals, TokenRow } from "../model/tokenUsage";
import { tokenCount } from "../model/amounts";
import { reportText } from "../model/tokenReportWords";
import { CACHE_WRITE_1H, CACHE_WRITE_5M } from "../model/tokenPrices";
import type { TokenView } from "../model/tokenGroupings";
import {
  TOKEN_FIGURES,
  type TokenFigure,
  type TokenFigureKey,
} from "../model/tokenFigures";

export interface TokenColumn extends Omit<TokenFigure, "text"> {
  readonly text: (totals: TokenTotals) => string;
  readonly label: string;
  /** What the heading's tooltip says the column is. */
  readonly title: string;
}

/** What the priced figures of `t` leave out, and why; undefined: nothing. */
export function unpricedWords(t: TokenTotals): string | undefined {
  return t.unpricedTokens === 0
    ? undefined
    : `DevHub の価格表に価格がない ${t.unpricedModels.join("、")} の ${tokenCount(t.unpricedTokens)} トークンは、費用と重み付き入力に含まない`;
}

const COLUMN_WORDS: Readonly<
  Record<TokenFigureKey, Pick<TokenColumn, "label" | "title">>
> = {
  input: {
    label: "入力",
    title: "キャッシュから読み取りも書き込みもしなかった入力",
  },
  cacheRead: {
    label: "キャッシュ読み取り",
    title: "Prompt cache から読み取った入力",
  },
  cacheWrite: {
    label: "キャッシュ書き込み",
    title: "Prompt cache に書き込んだ入力（5 分と 1 時間）",
  },
  output: { label: "出力", title: "生成したトークン" },
  total: {
    label: "合計",
    title: "キャッシュを含む処理済みのすべての入力と出力",
  },
  weightedInput: {
    label: "重み付き入力",
    title: `基本入力価格に換算した入力トークン: キャッシュ読み取りはモデルの読み取り価格、書き込みは ${String(CACHE_WRITE_5M)} 倍（5 分）と ${String(CACHE_WRITE_1H)} 倍（1 時間）`,
  },
  hitRate: { label: "ヒット率", title: "全入力のうちキャッシュ読み取りの割合" },
  cost: {
    label: "見積もり費用",
    title:
      "Anthropic の API 定価での見積もり。Claude プランではこの額は請求されない。",
  },
};

const columnsOf = (view: TokenView): readonly TokenColumn[] =>
  TOKEN_FIGURES[view].map(({ key, value, text }) => ({
    key,
    value,
    text: (totals) => text(totals, "価格なし"),
    ...COLUMN_WORDS[key],
  }));

export const TOKEN_COLUMNS: Readonly<
  Record<TokenView, readonly TokenColumn[]>
> = { raw: columnsOf("raw"), weighted: columnsOf("weighted") };

/** Each view's column a table is first sorted by. */
export const DEFAULT_SORT: Readonly<Record<TokenView, TokenFigureKey>> = {
  raw: "total",
  weighted: "cost",
};

export interface TokenSort {
  readonly key: TokenFigureKey;
  readonly ascending: boolean;
}

export function columnOf(view: TokenView, key: TokenFigureKey): TokenColumn {
  return (
    TOKEN_COLUMNS[view].find((column) => column.key === key) ??
    TOKEN_COLUMNS[view].find((column) => column.key === DEFAULT_SORT[view])!
  );
}

export function sortTokenRows(
  rows: readonly TokenRow[],
  view: TokenView,
  sort: TokenSort,
): TokenRow[] {
  const value = columnOf(view, sort.key).value;
  return [...rows].sort(
    (a, b) =>
      (sort.ascending ? 1 : -1) * (value(a.totals) - value(b.totals)) ||
      b.totals.total - a.totals.total ||
      byName(reportText(a.label, "ja"), reportText(b.label, "ja")),
  );
}

/** The parts of the input, in the order the summary's bar lays them. */
export const INPUT_PARTS = [
  { key: "input", label: "キャッシュなし" },
  { key: "cacheRead", label: COLUMN_WORDS.cacheRead.label },
  { key: "cacheWrite5m", label: `${COLUMN_WORDS.cacheWrite.label} 5 分` },
  { key: "cacheWrite1h", label: `${COLUMN_WORDS.cacheWrite.label} 1 時間` },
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
export function inputParts(totals: TokenTotals, view: TokenView): InputPart[] {
  const of = view === "raw" ? totals : totals.weightedParts;
  const whole = INPUT_PARTS.reduce((sum, part) => sum + of[part.key], 0);
  return INPUT_PARTS.map((part) => ({
    key: part.key,
    label: part.label,
    amount: of[part.key],
    share: whole > 0 ? of[part.key] / whole : 0,
  }));
}
