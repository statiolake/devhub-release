/**
 * The screener (`docs/orchestrator.md`, "Screening: the screener, then the
 * leader"): a light model that reads a member's escalation before anyone
 * else, in a session of its own with no history (a `quick_text` step,
 * `main/orchestrator/quickAsk.ts`). It sees only what the escalation
 * carries — its kind, title, body, buttons, links and how many files are
 * attached — and judges it by `SCREENER_CRITERIA` (`model/ruleCards.ts`):
 * back to its raiser, straight to the master, or to the leader.
 *
 * Pure: the question and the reading of its reply.
 */

import {
  SCREENER_VERDICTS,
  isScreenerVerdict,
  type Escalation,
  type ScreenerVerdict,
} from "./escalations.js";
import { SCREENER_CARDS, SCREENER_CRITERIA } from "./ruleCards.js";

/** What of an escalation the screener is shown: its own text, nothing else. */
export type ScreenedText = Pick<
  Escalation,
  | "kind"
  | "title"
  | "question"
  | "links"
  | "linkLabels"
  | "recommendation"
  | "step"
  | "suppress"
>;

/** The screener's question about `escalation`, `attachments` files with it. */
export function screenerPrompt(
  escalation: ScreenedText,
  attachments: number,
): string {
  const { selfContained, worth, toMaster } = SCREENER_CRITERIA;
  const about =
    escalation.step !== undefined
      ? `ワークフローの工程「${escalation.step}」の承認`
      : escalation.suppress !== undefined
        ? `イベント ${escalation.suppress.event}${escalation.suppress.subject === "" ? "" : ` (${escalation.suppress.subject})`} の通知を止める許し`
        : "問い";
  const options = escalation.question.options ?? [];
  return [
    "あなたはスクリーナー。チームのメンバーが上げたエスカレーション (マスターへの問い) を、下の文面だけで審査する。ツールは使わない。経緯は知らなくてよい: 文面だけで判断できるかを見るのが仕事。",
    "",
    "基準:",
    `1. ${selfContained.ja}。`,
    `2. ${worth.ja}。`,
    `3. ${toMaster.ja}。`,
    "",
    "判定 (どれか 1 つ):",
    ...SCREENER_VERDICTS.map(
      (verdict) => `- ${verdict}: ${SCREENER_CARDS[verdict].when.ja}。`,
    ),
    "",
    `答え方: 1 行目に判定の語だけ (${SCREENER_VERDICTS.join(" / ")})。2 行目に理由を日本語で 1 文。ほかには何も書かない。`,
    "",
    "--- エスカレーション ---",
    `種類: ${about}`,
    `題: ${escalation.title}`,
    "本文:",
    escalation.question.markdown,
    ...(options.length === 0 ? [] : [`ボタン: ${options.join(" / ")}`]),
    ...(escalation.recommendation === undefined
      ? []
      : [`推奨: ${escalation.recommendation.text}`]),
    ...(escalation.links.length === 0
      ? []
      : [
          "リンク:",
          ...escalation.links.map((link) => {
            const label = escalation.linkLabels?.[link];
            return `- ${link}${label === undefined ? "" : ` (${label})`}`;
          }),
        ]),
    ...(attachments === 0
      ? []
      : [
          `添付: ${String(attachments)} 件 (マスターには見える。あなたには中身は見えない)`,
        ]),
    "--- ここまで ---",
  ].join("\n");
}

/** The screener's reply, read: its verdict and reason, or why it does not read. */
export type ScreenerReply =
  | {
      readonly kind: "verdict";
      readonly verdict: ScreenerVerdict;
      readonly reason: string;
    }
  | { readonly kind: "unreadable"; readonly why: string };

/**
 * The reply read: its first line one verdict word (Markdown emphasis,
 * quotes and a trailing colon aside), the rest the reason, one sentence
 * or a few lines joined. Anything else does not read — never guessed.
 */
export function screenerReplyOf(reply: string): ScreenerReply {
  const lines = reply
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const [first, ...rest] = lines;
  if (first === undefined)
    return { kind: "unreadable", why: "スクリーナーが何も答えなかった" };
  const word = first
    .replace(/[*`"'「」]/gu, "")
    .replace(/[:：。.]$/u, "")
    .trim()
    .toLowerCase();
  if (!isScreenerVerdict(word))
    return {
      kind: "unreadable",
      why: `スクリーナーの答えの 1 行目が判定 (${SCREENER_VERDICTS.join(" / ")}) でない: ${JSON.stringify(first.slice(0, 80))}`,
    };
  const reason = rest.join(" ").trim();
  if (reason === "")
    return {
      kind: "unreadable",
      why: `スクリーナーが ${word} の理由を書かなかった`,
    };
  return { kind: "verdict", verdict: word, reason };
}

/** Who released an escalation the screener sent straight to the master (`Escalation.screened.by`). */
export const SCREENER_BY = "screener";
