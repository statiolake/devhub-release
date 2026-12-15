/**
 * A request DevHub declines, said twice: `message` to whoever asked as it
 * asked (the CLI's sentence, which may name its own forms, a pane's id and
 * `--force`), and `shown` to the person in the window — Japanese, what
 * they need to act, no ids or CLI forms. Where a refusal reaches the
 * window it is drawn by `shown` (`errorWire`'s `request_refused`): one
 * wording site for every refusal, whichever request it refused.
 */
export class Refusal extends Error {
  readonly shown: string;
  constructor(message: string, shown: string = message) {
    super(message);
    this.name = "Refusal";
    this.shown = shown;
  }
}
