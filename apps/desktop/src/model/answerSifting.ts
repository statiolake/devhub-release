/**
 * Who reads the master's answer to a member's escalation, when it is in words
 * (`docs/orchestrator.md`, "The person's answer, and the leader's"): a leader
 * only where they object to what was asked, or their reason is a lesson for
 * other cases; else it is the member's alone. One question to the screener's
 * profile, short, with nothing kept.
 */

import type { Escalation } from "./escalations.js";
import type { AnswerDelivery } from "./tasks.js";

export type AnswerReader = "leader" | "member";

/** What of the escalation the question carries. */
const BODY_MAX = 3_000;

export function siftPrompt(
  asked: Pick<Escalation, "title" | "question" | "recommendation">,
  answer: AnswerDelivery,
): string {
  const options = asked.question.options ?? [];
  return [
    "チームのメンバーが上げた問いに、マスターが文章で答えた。この答えをリーダー (メンバーをまとめ、計画と担当を決める者) にも読ませるか、そのままメンバーに渡すだけでよいかを選ぶ。ツールは使わない。",
    "",
    "leader を選ぶのは次のどれかのときだけ:",
    "- 異を唱えている: 問いの内容・前提・方針・進め方を否定している、やり直し・差し戻し・中止を求めている。",
    "- 学びになる: そう判断した理由や好み、決まりが書かれていて、ほかのタスクや今後の判断にも当てはまる。",
    "- メンバーだけでは果たせない指示がある: 担当やモデルを替える、タスクを分ける・足す・順を変える、ほかのタスクやエスカレーションにも及ぶ。",
    "",
    "member を選ぶ: ただの承認や選択 (「OK」「それで進めて」「A で」)、聞かれたことへの答え、この問いだけに効く細かな注文や情報。理由が書かれていても、この問いだけの事情なら member。",
    "どちらか迷うときは leader。",
    "",
    "答え方: leader か member の 1 語だけ。",
    "",
    "--- メンバーの問い ---",
    `題: ${asked.title}`,
    asked.question.markdown.slice(0, BODY_MAX),
    ...(options.length === 0 ? [] : [`選択肢: ${options.join(" / ")}`]),
    ...(asked.recommendation === undefined
      ? []
      : [`メンバーの推奨: ${asked.recommendation.text}`]),
    "--- マスターの答え ---",
    ...answer.answers.flatMap(({ option, text }) => [
      ...(option === undefined ? [] : [`選んだ選択肢: ${option}`]),
      ...(text === option ? [] : [text]),
    ]),
    "--- ここまで ---",
  ].join("\n");
}

/** The reply read; undefined: it names neither, or both. */
export function answerReader(reply: string): AnswerReader | undefined {
  const named = new Set(reply.toLowerCase().match(/\b(?:leader|member)\b/gu));
  return named.size === 1 ? ([...named][0] as AnswerReader) : undefined;
}
