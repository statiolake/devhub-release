import type { MaskedField } from "./notice.js";

/**
 * What the person types with one row of a question about a secret (a password,
 * a passphrase, an answer to a server's question): `row` is that row's word.
 * The text goes to the answer only, with that row; the other rows take
 * nothing typed.
 */
export interface QuestionInput extends MaskedField {
  readonly row: string;
}
