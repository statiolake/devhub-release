/**
 * What the person types with one row of a question about a secret (a password,
 * a passphrase, an answer to a server's question): `row` is that row's word,
 * `label` names the field, and `remember`, when offered, is the checkbox that
 * keeps what was typed. The text is masked as it is typed and goes to the
 * answer only, with that row; the other rows take nothing typed.
 */
export interface QuestionInput {
  readonly row: string;
  readonly label: string;
  readonly remember?: string;
}
