/**
 * What answers a request that asks questions: made here of what was picked and
 * written, by the card (the window's and the phone's) and by
 * `devhub --tell agent answer` alike, and read here by every adapter.
 *
 * A question may be left unanswered. It then has no entry in
 * `RequestAnswer.values`, never an empty text: each adapter says to its CLI
 * that the question was not answered.
 */

import type { Question, RequestAnswer } from "./conversation.js";

/** What is given to one question: its options picked, by label, and words of one's own. */
export interface QuestionPick {
  readonly options: readonly string[];
  readonly words: string | undefined;
}

export type QuestionAnswers = Extract<RequestAnswer, { kind: "answers" }>;

/** Why a pick is no answer: words where only options are taken, or more than one answer where one is. */
export type PickProblem = "words" | "several";

/**
 * The answer `picks` (by question id) make, or what is wrong with the first
 * pick that makes none. `note` is kept with each question answered.
 */
export function questionsAnswer(
  questions: readonly Question[],
  picks: Readonly<Record<string, QuestionPick | undefined>>,
  note?: string,
):
  | {
      readonly answer: QuestionAnswers;
      readonly unanswered: readonly Question[];
    }
  | { readonly question: Question; readonly problem: PickProblem } {
  const values: Record<string, string | readonly string[]> = {};
  const notes: Record<string, string> = {};
  const unanswered: Question[] = [];
  for (const question of questions) {
    const pick = picks[question.id];
    const words = pick?.words?.trim() ?? "";
    if (words !== "" && !question.allowsOther)
      return { question, problem: "words" };
    const given = [
      ...new Set(pick?.options ?? []),
      ...(words === "" ? [] : [words]),
    ];
    if (given.length === 0) {
      unanswered.push(question);
      continue;
    }
    if (!question.multiSelect && given.length > 1)
      return { question, problem: "several" };
    values[question.id] = question.multiSelect ? given : given[0]!;
    if (note !== undefined) notes[question.id] = note;
  }
  return {
    answer: {
      kind: "answers",
      values,
      ...(note === undefined ? {} : { notes }),
    },
    unanswered,
  };
}

/** What `values` answers question `id` with; nothing for one left unanswered. */
export function givenTo(
  id: string,
  values: QuestionAnswers["values"],
): readonly string[] {
  const value = values[id];
  return value === undefined ? [] : typeof value === "string" ? [value] : value;
}
