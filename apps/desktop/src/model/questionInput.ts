import type { MaskedField } from "./notice.js";

/**
 * `row` is the word of the row that takes the text. The text goes to the answer
 * only with that row; the others take nothing typed.
 */
export interface QuestionInput extends MaskedField {
  readonly row: string;
}
