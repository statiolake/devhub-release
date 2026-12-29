/**
 * The screener (`docs/orchestrator.md`, "Screening: the screener, then the
 * leader"): a session of its own, new each time, that reads an agent's
 * escalation on its way up one level (a member's before the leader, the
 * leader's own before the master), on `[orchestrator.purposes] screener`'s
 * profile (unset: `quick_text`'s) as that profile is — a bare one as its
 * CLI's one-shot mode (`main/orchestrator/oneShot.ts`), any other as a GUI
 * session (`main/orchestrator/quickAsk.ts`). It sees only what the escalation
 * carries — its kind, title, body, buttons, links and how many files are
 * attached — and the facts DevHub read of its task (its steps, its Issue
 * and pull requests), and judges it by `SCREENER_CRITERIA` (`model/ruleCards.ts`):
 * back to its raiser, straight to the master, or to the leader. In the
 * same reply it summarises the escalation:
 * kept on it (`Escalation.summary`), never shown to the person, it is
 * what the main leader is told the escalation was when the master
 * answers it (`AnswerCopies.#sendLeaderCopy`).
 *
 * Pure: the question and the reading of its reply.
 */

import { onlyWordOf } from "./replyWord.js";
import {
  SCREENER_VERDICTS,
  isScreenerVerdict,
  type Escalation,
  type ScreenerVerdict,
} from "./escalations.js";
import {
  SCREENER_CARDS,
  SCREENER_CRITERIA,
  SCREENER_ORDER,
} from "./ruleCards.js";
import { STEP_FACTS_NAME, concernsBlock } from "./escalationBrief.js";
import { RUNG_WORDS } from "./row.js";
import { bothRead, type Reason } from "./refusal.js";
import { saidLines } from "./cutText.js";

/** What an escalation's raiser recommends, said on a line of its own. */
export const recommendedWords = (what: string): string => `推奨: ${what}`;

/** The label of the summary section of the screener's reply. */
const SUMMARY_LABEL = "要約:";

/** What of an escalation the screener is shown: its own text, nothing else. */
export type ScreenedText = Pick<
  Escalation,
  | "kind"
  | "title"
  | "question"
  | "links"
  | "linkLabels"
  | "recommendation"
  | "suppress"
  | "origin"
  | "returns"
>;

/**
 * The screener's question about `escalation`, `attachments` files with it,
 * the facts of its task (`facts`: `stepFactsLine` and `cardFactsLine`, said
 * in every case, so neither criterion 4 nor what exists already is guessed
 * at) and what DevHub's pre-checks found
 * (`concerns`, `model/escalationBrief.ts`): put to it to weigh with the
 * rest, never a verdict of their own. How it was sent back before and what
 * its raiser said to that (`Escalation.returns`) is shown with it, for the
 * screener to think again; the earlier words are not, so the text is judged
 * by itself.
 */
export function screenerPrompt(
  escalation: ScreenedText,
  attachments: number,
  facts: readonly string[],
  concerns: readonly string[] = [],
): string {
  const { selfContained, worth, toMaster, stepless } = SCREENER_CRITERIA;
  const about =
    escalation.suppress !== undefined
      ? `イベント ${escalation.suppress.event}${escalation.suppress.subject === "" ? "" : ` (${escalation.suppress.subject})`} の通知を止める許し`
      : "問い";
  const options = escalation.question.options ?? [];
  const returns = escalation.returns ?? [];
  const raiser =
    RUNG_WORDS[escalation.origin === "leader" ? "leader" : "member"];
  return [
    `あなたはスクリーナー。チームの${raiser}が上げたエスカレーション (マスターへの問い) を、下の文面だけで審査する。経緯は知らなくてよい: 文面だけで判断できるかを見るのが仕事。${
      escalation.origin === "leader"
        ? "リーダーが上げたものなので、return と leader はどちらもリーダーに返る (leader は、マスターではなくリーダーが自分で決められるという意味)。"
        : ""
    }`,
    "",
    "基準:",
    `1. ${selfContained.ja}。`,
    `2. ${worth.ja}。`,
    `3. ${toMaster.ja}。`,
    `4. ${stepless.ja}。基準 4 を当てはめるのは、下の「${STEP_FACTS_NAME}」がそう言うとき (承認待ちの工程があるとき) だけ。ほかのときに --step を付けて上げ直すよう求めてはいけない。`,
    "",
    `${SCREENER_ORDER.ja}。`,
    "",
    "判定 (どれか 1 つ):",
    ...SCREENER_VERDICTS.map(
      (verdict) => `- ${verdict}: ${SCREENER_CARDS[verdict].when.ja}。`,
    ),
    ...(escalation.suppress === undefined && options.length === 0
      ? [
          "",
          "ボタンがなく、答えが選べる問いなら、理由の末尾に「--option で選択肢を付けるとマスターはボタンで答えられる」と添えてよい。これは提案で、差し戻す理由にはしない。",
        ]
      : []),
    ...(escalation.suppress === undefined
      ? []
      : [
          "",
          "通知を止める許しの問いは、まず通知の読み違いでないかを確かめる: その通知 (CI の失敗、レビューのスレッド、作業が止まっている等) はメンバーの次の一手で消せるものではないか。メンバーが「自分のせいではない」「することがない」と取り違えているだけなら return で正しい一手を返す。本当に対応できない・不要な通知 (外の都合で長く続く、タスクと関係がない) で、止めてよいかがマスターにしか決められないときだけ master に上げる。リーダーが決められるなら leader。",
        ]),
    "",
    ...facts,
    ...(concerns.length === 0 ? [] : ["", concernsBlock(concerns)]),
    ...(returns.length === 0
      ? []
      : [
          "",
          `これは差し戻したものの上げ直し。これまでの差し戻しの理由と、${raiser}の返事 (古い順。前の文面は見せない):`,
          ...returns.flatMap(({ reason, reply }) => [
            `- スクリーナー: ${reason}`,
            `- ${raiser}: ${reply}`,
          ]),
          `返事を読んで、前の判定から考え直す。返事が理由を解くなら (例: 自分で決められるはずだと差し戻したが、必ずマスターに確認するよう指示されていた)、差し戻しを撤回して master か leader を選ぶ。文面が前と同じでも、それを理由に差し戻さない。もう一度 return にするのは、返事を読んでも理由が残るときだけで、返事のどこがなぜ足りないかを理由に書く。前の差し戻しと逆の直しや、新しい注文を付けない。マスターは返事を読まない: 自己完結しているかは下の文面だけで見て、判断に要ることが返事にしかなければ、それを本文に書くよう求める。`,
        ]),
    "",
    `答え方: 1 行目に判定の語だけ (${SCREENER_VERDICTS.join(" / ")})。2 行目に理由を日本語で 1 文。3 行目に「${SUMMARY_LABEL}」とだけ書き、4 行目から 3 行以内でこのエスカレーションの要約を日本語で: マスターに何を決めてほしいか、その拠り所 (効いている事実)、選択肢。要約は判定によらず必ず書く。ほかには何も書かない。`,
    "",
    "--- エスカレーション ---",
    `種類: ${about}`,
    `題: ${escalation.title}`,
    "本文:",
    escalation.question.markdown,
    ...(options.length === 0 ? [] : [`ボタン: ${options.join(" / ")}`]),
    ...(escalation.recommendation === undefined
      ? []
      : [recommendedWords(escalation.recommendation.text)]),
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

/** The screener's reply, read: its verdict, reason and summary, or why it does not read. */
export type ScreenerReply =
  | {
      readonly kind: "verdict";
      readonly verdict: ScreenerVerdict;
      readonly reason: string;
      /** The escalation, summarised for the main leader (`Escalation.summary`). */
      readonly summary: string;
    }
  | { readonly kind: "unreadable"; readonly reason: Reason };

/**
 * The reply read: its first line one verdict word (`onlyWordOf`), then the reason (one sentence or a
 * few lines joined) up to the line labelled `要約:`, and after that label
 * the summary. Anything else — no verdict, no reason, no summary — does
 * not read: never guessed.
 */
export function screenerReplyOf(reply: string): ScreenerReply {
  const lines = saidLines(reply);
  const [first, ...rest] = lines;
  if (first === undefined)
    return {
      kind: "unreadable",
      reason: bothRead("スクリーナーが何も答えなかった"),
    };
  const word = onlyWordOf(first)?.toLowerCase();
  if (!isScreenerVerdict(word))
    return {
      kind: "unreadable",
      reason: {
        message: `スクリーナーの答えの 1 行目が判定 (${SCREENER_VERDICTS.join(" / ")}) でない: ${JSON.stringify(first.slice(0, 80))}`,
        shown: "スクリーナーの答えに判定がありませんでした",
      },
    };
  const label = rest.findIndex((line) => summaryHead(line) !== undefined);
  const reason = (label === -1 ? rest : rest.slice(0, label)).join(" ").trim();
  if (reason === "")
    return {
      kind: "unreadable",
      reason: {
        message: `スクリーナーが ${word} の理由を書かなかった`,
        shown: "スクリーナーが判定の理由を書きませんでした",
      },
    };
  const summary =
    label === -1
      ? ""
      : [summaryHead(rest[label] ?? "") ?? "", ...rest.slice(label + 1)]
          .filter((line) => line !== "")
          .join("\n")
          .trim();
  if (summary === "")
    return {
      kind: "unreadable",
      reason: bothRead("スクリーナーがエスカレーションの要約を書かなかった"),
    };
  return { kind: "verdict", verdict: word, reason, summary };
}

/**
 * A line that opens the summary section (`要約:`, Markdown emphasis or a
 * heading mark aside): what follows the label on it (maybe nothing), or
 * `undefined` for any other line.
 */
function summaryHead(line: string): string | undefined {
  const match = /^(?:#+\s*)?[*_]*要約[*_]*\s*[:：][*_]*\s*(.*)$/u.exec(line);
  return match === null ? undefined : (match[1] ?? "").trim();
}

/** Who released an escalation the screener sent straight to the master (`Screening.released`). */
export const SCREENER_BY = "screener";

/**
 * The release note of an escalation the screener sent straight to the
 * master (`Screening.released`): its reason is one fact, kept on
 * the screener's verdict (`Escalation.screener.reason`) — the board, the
 * CLI and the log read it there.
 */
export const SCREENER_RELEASE_NOTE =
  "スクリーナーの判定による (理由はスクリーナーの判定にある)";

/**
 * The release note of the leader's own escalation put on the board because
 * the screener gave no verdict (`Screening.#screened`): the
 * leader judged it the master's when it raised it, and the failure, with
 * why, is on the screener's record (`Escalation.screener`), said on its row.
 */
export const SCREENER_FAILED_NOTE =
  "スクリーナーが判定できなかったので、リーダーが上げたとおりに出した (理由はスクリーナーの記録にある)";
