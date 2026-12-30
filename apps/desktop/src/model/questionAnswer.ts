/**
 * What answers a request that asks questions: made here of what was picked and
 * written, by the window's card, the phone's and `devhub --tell agent answer`,
 * and read here by every adapter.
 *
 * A question left unanswered has no entry in `RequestAnswer.values`, never an
 * empty text: each adapter says to its CLI that it was not answered.
 */

import { ok, refused, type Result } from "./result.js";
import type {
  Question,
  QuestionAnswer,
  RequestAnswer,
} from "./conversation.js";

export type QuestionAnswers = Extract<RequestAnswer, { kind: "answers" }>;

/**
 * `words`: words where only options are taken; `several`: more than one answer
 * where one is.
 */
export type PickProblem = "words" | "several";

/**
 * The answer `picks` (by question id) make, or what is wrong with the first
 * pick that makes none. `note` is kept with each question answered.
 */
export function questionsAnswer(
  questions: readonly Question[],
  picks: Readonly<
    Record<string, Pick<QuestionAnswer, "chosen" | "written"> | undefined>
  >,
  note?: string,
): Result<
  {
    readonly answer: QuestionAnswers;
    readonly unanswered: readonly Question[];
  },
  { readonly question: Question; readonly problem: PickProblem }
> {
  const values: Record<string, string | readonly string[]> = {};
  const notes: Record<string, string> = {};
  const unanswered: Question[] = [];
  for (const question of questions) {
    const pick = picks[question.id];
    const words = pick?.written?.trim() ?? "";
    if (words !== "" && !question.allowsOther)
      return refused({ question: question, problem: "words" });
    const given = [
      ...new Set(pick?.chosen ?? []),
      ...(words === "" ? [] : [words]),
    ];
    if (given.length === 0) {
      unanswered.push(question);
      continue;
    }
    if (!question.multiSelect && given.length > 1)
      return refused({ question: question, problem: "several" });
    values[question.id] = question.multiSelect ? given : given[0]!;
    if (note !== undefined) notes[question.id] = note;
  }
  return ok({
    answer: {
      kind: "answers",
      values,
      ...(note === undefined ? {} : { notes }),
    },
    unanswered,
  });
}

export function givenTo(
  id: string,
  values: QuestionAnswers["values"],
): readonly string[] {
  const value = values[id];
  return value === undefined ? [] : typeof value === "string" ? [value] : value;
}
