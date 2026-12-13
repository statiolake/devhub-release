/**
 * What the status bar's message shows, and which output goes to an output
 * buffer (`docs/editor.md` "The chrome", "Command output"). An engine
 * keeps its last message until a command says another, so a message is
 * new when it is another object than the one this engine was last seen
 * with. A new one-line message is shown (`shown`, the status bar's); a
 * message of more than one line is a command's output, taken by the
 * controller (`takeOutput`) into that command's output buffer
 * (`session/output.ts`), and nothing is shown after it. An error is
 * neither: the controller says it where it belongs (`feedback.ts`), and
 * the status bar's message goes, as it is no longer the last thing said. A
 * command line that ran and said nothing leaves nothing (`:noh`, `/foo`,
 * `:3`): a modern editor does not echo what was typed, and the message
 * from before goes (the controller empties `shown` as the line runs).
 */

import type { Engine, Message } from "../core/engine";

/** Output of more than one line, for its command's buffer. */
export interface CommandOutput {
  /** The command (`:ls`); a message no command named is `メッセージ`'s. */
  readonly command: string;
  readonly text: string;
}

/** The buffer of messages of more than one line that no command named. */
export const MESSAGES_OUTPUT = "メッセージ";

export class MessageCenter {
  private readonly seen = new WeakMap<Engine, Message | undefined>();
  /** The one-line message shown. */
  shown: string | undefined;
  /** Output said since `takeOutput` last took it. */
  private output: CommandOutput | undefined;
  /** An error said since `takeError` last took it: where it goes is the controller's (`feedback.ts`). */
  private error: string | undefined;

  /** Look at `engine`'s message after a command; true when what shows changed. */
  note(engine: Engine): boolean {
    const message = engine.message;
    const known = this.seen.has(engine) && this.seen.get(engine) === message;
    this.seen.set(engine, message);
    if (known || message === undefined) return false;
    // Vim says some failures as plain messages (`E385` with 'nowrapscan'):
    // a coded one is an error all the same.
    if (message.error || /^E\d+:/u.test(message.text)) {
      this.error = message.text;
      this.shown = undefined;
    } else if (isOutput(message)) {
      this.output = {
        command: message.output ?? MESSAGES_OUTPUT,
        text: message.text,
      };
      this.shown = undefined;
    } else {
      this.shown = message.text;
    }
    return true;
  }

  /** The error said by the commands noted since the last call, if any. */
  takeError(): string | undefined {
    const error = this.error;
    this.error = undefined;
    return error;
  }

  /** The output said by the commands noted since the last call, if any. */
  takeOutput(): CommandOutput | undefined {
    const output = this.output;
    this.output = undefined;
    return output;
  }
}

/** More than one line: an output buffer's, not the message line's. */
export function isOutput(message: Message): boolean {
  return message.text.includes("\n");
}
