/**
 * Who reads the master's answer to a member's escalation, when it is in words
 * (`docs/orchestrator.md`, "The person's answer, and the leader's").
 */

import { headOf } from "./cutText.js";
import { pickedAnswer } from "./leaderMemory.js";
import { isAddressee } from "./row.js";
import { onlyWordOf } from "./replyWord.js";
import type { Escalation } from "./escalations.js";
import type { Addressee } from "./row.js";
import type { AnswerDelivery } from "./tasks.js";

/**
 * Which of the master's worded answers to a member's escalation a leader reads,
 * each with how it is told ("answerSifting.ts" asks by these).
 */
const LEADER_READS = [
  {
    answer: "異を唱えたもの",
    told: "問いの内容・前提・方針・進め方を否定している、やり直し・差し戻し・中止を求めている",
  },
  {
    answer: "理由がほかの件にも通じる学びになるもの",
    told: "そう判断した理由や好み、決まりが書かれていて、ほかのタスクや今後の判断にも当てはまる",
  },
  {
    answer: "メンバーだけでは果たせない指示",
    told: "担当やモデルを替える、タスクを分ける・足す・順を変える、ほかのタスクやエスカレーションにも及ぶ",
  },
] as const;

/** What of the escalation the question carries. */
const BODY_MAX = 3_000;

export function siftPrompt(
  asked: Pick<Escalation, "title" | "question" | "recommendation">,
  answer: AnswerDelivery,
): string {
  const options = asked.question.options ?? [];
  return [
    "チームのメンバーが上げた問いに、マスターが文章で答えた。この答えをリーダー (メンバーをまとめ、計画と担当を決める者) にも読ませるか、そのままメンバーに渡すだけでよいかを選ぶ。",
    "",
    "leader を選ぶのは次のどれかのときだけ:",
    ...LEADER_READS.map(({ answer, told }) => `- ${answer}: ${told}。`),
    "",
    "member を選ぶ: ただの承認や選択 (「OK」「それで進めて」「A で」)、聞かれたことへの答え、この問いだけに効く細かな注文や情報。理由が書かれていても、この問いだけの事情なら member。",
    "どちらか迷うときは leader。",
    "",
    "答え方: leader か member の 1 語だけ。",
    "",
    "--- メンバーの問い ---",
    `題: ${asked.title}`,
    headOf(asked.question.markdown, BODY_MAX),
    ...(options.length === 0 ? [] : [`選択肢: ${options.join(" / ")}`]),
    ...(asked.recommendation === undefined
      ? []
      : [`メンバーの推奨: ${asked.recommendation.text}`]),
    "--- マスターの答え ---",
    ...answer.answers.map(({ option, text }) => pickedAnswer(option, text)),
    "--- ここまで ---",
  ].join("\n");
}

/** The reply read; undefined: it is neither. */
export function answerReader(reply: string): Addressee | undefined {
  const word = onlyWordOf(reply)?.toLowerCase();
  return isAddressee(word) ? word : undefined;
}
