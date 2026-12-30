import { scrubCredentials } from "./secretShapes.js";

/** The person's no is asked about, not tried against again. */
export const ASK_WHY_FIRST = "理由を聞かずに繰り返さないでください。";

export const RETRY_CHANGES_NOTHING = "再試行しても結果は変わりません";

/**
 * Why something did not come about, in the words of each of the two who read
 * it: what a `Refusal` says, and what is written down of a failure that is kept
 * rather than thrown. Made of a failure with `reasonOf` (`model/failure.ts`).
 *
 * A field called `reason` is this, or one string where only one of the two
 * reads it. What the person is told under a summary, why and what to do, is a
 * wording's `detail` (`because`, `model/notice.ts`).
 */
export interface Reason {
  /** To whoever asked, `devhub --tell`'s reader, a log: all that is known. */
  readonly message: string;
  /** To the person: Japanese, what they need to act. */
  readonly shown: string;
}

/**
 * What only the person can do, asked for through the Agent (`message`) and
 * told to the person (`shown`). `steps` ends in て; `first` is what the Agent
 * does with it.
 */
export function personDoes(steps: string, first = ""): Reason {
  return {
    message: `マスターに${first}、${steps}もらってください。`,
    shown: `${steps}ください。`,
  };
}

export type ReasonReader = keyof Reason;

export function bothRead(sentence: string): Reason {
  return { message: sentence, shown: sentence };
}

/**
 * `reason` inside a sentence of each reader's: what it was that failed, before
 * why.
 */
export function reasonIn(
  reason: Reason,
  put: (why: string) => string,
  putShown: (why: string) => string = put,
): Reason {
  return { message: put(reason.message), shown: putShown(reason.shown) };
}

/** What whoever asked is told, where that says more than the person's words do. */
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
 * An error whose words were written for a reader (`docs/window-and-pages.md`,
 * "Whose words a failure is"). Its subclasses add what a caller branches on,
 * never words.
 *
 * `message` is as whoever asked did (the CLI's sentence, which may name its own
 * forms, a pane's id and `--force`, and the inner failure it rests on); `shown`
 * has no ids, CLI forms or internal text. Neither holds what can be nothing but
 * a credential (`secretShapes.ts`), whatever was put into it.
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
 * The person's own "no" to a question DevHub put to them. Whoever asked is told
 * it whole, as any refusal. To the person it is no news and no error: they have
 * just answered, so it is never a notice (`errorWire` marks it `reported`), and
 * what came of it is said calmly where its subject is drawn (an Agent's
 * `declined`), with what asks again. A question nobody answered is a plain
 * `Refusal`.
 */
export class Declined extends Refusal {
  override readonly name = "Declined";
}
