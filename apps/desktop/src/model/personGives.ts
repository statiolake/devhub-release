/**
 * What only the person gives: a permission, or an answer of theirs
 * (`docs/decisions/secrets.md`, record 19).
 *
 * A command that gives one says so where it is declared: a verb in its card
 * (`VerbCard.gives`), a `pane` line beside its request (`PANE_GIVES`). It is
 * taken from DevHub's own window, and from a command whose process is in a
 * terminal that only the person has used (`PersonProof`); from any other
 * caller it is refused, whatever that caller says it is. Taking a permission
 * away, and refusing, give nothing: they need no proof.
 */

/** What a command gives in the person's name, for its refusal. */
export interface PersonGives {
  /** What it does, as a clause: 「エージェントに許可を与える」. */
  readonly what: string;
  /** Where in the window the person does the same. */
  readonly where: string;
  /** What of it anyone may still do, as a sentence. */
  readonly anyone?: string;
}

/** Whether the process that runs a command is known to be the person's. */
export type PersonProof =
  /** It is in a terminal of DevHub's here that only the person has used. */
  | { readonly kind: "terminal" }
  /** It is not known to be: why, as a clause. */
  | { readonly kind: "none"; readonly reason: string };

/** Whether `proof` says it is the person's: no proof is none. */
export function provesPerson(proof: PersonProof | undefined): boolean {
  return proof?.kind === "terminal";
}

/** The refusal of what `gives` says, to a caller that `proof` does not prove. */
export function notThePersonsRefusal(
  gives: PersonGives,
  proof: PersonProof | undefined,
): string {
  const why =
    proof?.kind === "none"
      ? proof.reason
      : "マスターが実行したものだと DevHub は確かめていません";
  return `${gives.what}のは、マスターが DevHub のウインドウか、DevHub のあるマシンで自分で開いた DevHub のターミナルでします。${why}。何も変えていません。マスターは、${gives.where}で行ってください。コマンドでするなら、DevHub で新しいターミナルを開き、その中で同じコマンドを実行してください。マスターでないなら、繰り返さず、マスターに頼んでください。${gives.anyone ?? ""}`;
}
