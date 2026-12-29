/**
 * What a question tells the person beside its words: facts, each a label
 * and what it is, and what is used of a machine once they say yes. Main says
 * them and the dialog draws them (`shell/components/shell/Facts.tsx`), the
 * same in every question.
 */

export interface QuestionFact {
  readonly label: string;
  /** Each as it is written where it comes from, whole and in its order there. */
  readonly values: readonly string[];
  /** What the values do not say, and DevHub cannot tell. */
  readonly note?: string;
}

/**
 * What is run or used of a machine, beyond what is asked about itself. It is
 * drawn before every other fact, on the warning's ground: DevHub does not know
 * of any of it that it is harmless, and never says so.
 */
export interface UsedOfMachine {
  /** What the facts are, in a sentence. */
  readonly says: string;
  readonly facts: readonly QuestionFact[];
  /** What may be used besides, and is not among the facts. */
  readonly besides?: string;
  /** There is nothing of it to tell but `says`: no warning. */
  readonly quiet?: true;
}
