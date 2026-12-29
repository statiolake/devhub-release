import { scrubCredentials } from "./secretShapes.js";

/** What an Agent does about the person's no: it asks, it does not try again. */
export const ASK_WHY_FIRST = "理由を聞かずに繰り返さないでください。";

export const RETRY_CHANGES_NOTHING = "再試行しても結果は変わりません";

/**
 * Why something did not come about, in the words of each of the two who read
 * it: what a `Refusal` says, and what is written down of any failure that is
 * kept rather than thrown (an Agent that did not start, a task's step that
 * failed). Made of a failure with `reasonOf` (`model/failure.ts`).
 *
 * Why a thing did not come about is always its `reason`: this, or one string
 * where only one of the two reads it. What the person is then told under a
 * summary, why and what to do, is a wording's `detail` (`because`,
 * `model/notice.ts`).
 */
export interface Reason {
  /** To whoever asked, `devhub --tell`'s reader, a log: all that is known. */
  readonly message: string;
  /** To the person: Japanese, what they need to act. */
  readonly shown: string;
}

/** Which of the two reads it: where one function words both. */
export type ReasonReader = keyof Reason;

/** A sentence both readers are given as it is. */
export function bothRead(sentence: string): Reason {
  return { message: sentence, shown: sentence };
}

/** `reason` inside a sentence of each reader's: what it was that failed, before why. */
export function reasonIn(
  reason: Reason,
  put: (why: string) => string,
  putShown: (why: string) => string = put,
): Reason {
  return { message: put(reason.message), shown: putShown(reason.shown) };
}

/** What whoever asked is told of it, where that says more than the person's words do. */
export function saysMore(reason: Reason): string | undefined {
  return reason.message === reason.shown ? undefined : reason.message;
}

export function sameReason(
  a: Reason | undefined,
  b: Reason | undefined,
): boolean {
  return a?.message === b?.message && a?.shown === b?.shown;
}

/**
 * An error whose words were written for a reader: a request DevHub declines,
 * or one it could not carry out and says why. It is the one kind that is
 * (its subclasses add what a caller branches on, never words): any other
 * error's message is the program's own, for a log and a bug report
 * (`docs/window-and-pages.md`, "Whose words a failure is").
 *
 * Said twice: `message` to whoever asked as it asked (the CLI's sentence,
 * which may name its own forms, a pane's id and `--force`, and the inner
 * failure it rests on), and `shown` to the person in the window — Japanese,
 * what they need to act, no ids, CLI forms or internal text. Where one
 * reaches the window it is drawn by `shown` (`errorWire`,
 * `model/failure.ts`): one wording site for every refusal, whichever request
 * it refused. Neither holds what can be nothing but a credential
 * (`secretShapes.ts`), whatever was put into it.
 */
export class Refusal extends Error implements Reason {
  readonly shown: string;
  /** `shown` for the row of the setting it is about, which says itself which that is. */
  readonly atRow?: string;
  constructor(
    message: string,
    shown: string = message,
    options?: ErrorOptions & { readonly atRow?: string },
  ) {
    super(scrubCredentials(message), options);
    this.name = "Refusal";
    this.shown = scrubCredentials(shown);
    if (options?.atRow !== undefined)
      this.atRow = scrubCredentials(options.atRow);
  }
}

/**
 * The person's own "no" to a question DevHub put to them, wherever it was
 * asked. Whoever asked is told it whole, as any refusal. To the person it is
 * no news and no error: they have just answered, so it is never a notice
 * (`errorWire` marks it `reported`), and what came of it is said calmly where
 * its subject is drawn (an Agent's `declined`), with what asks again. A
 * question nobody answered is none of these: that is a plain `Refusal`.
 */
export class Declined extends Refusal {
  override readonly name = "Declined";
}
