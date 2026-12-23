/**
 * Where what an engine says goes (`docs/editor.md` "Feedback", "Command
 * output"). There is no message line: DevHub tells the person something
 * in one way, its notices. An engine keeps its last message until a
 * command says another, so a message is new when it is another object
 * than the one this engine was last seen with. Of a new one:
 *
 * - an error is the controller's to say where it belongs (`takeError`,
 *   `feedback.ts`);
 * - more than one line is a command's output, taken into that command's
 *   output buffer (`takeOutput`, `session/output.ts`);
 * - one line is an answer the person asked for, or a result the screen
 *   does not show: an info notice (`takeInfo`).
 *
 * A command that only did what the person can see says nothing: the
 * engine has no message for it.
 */

import type { Engine } from "../core/engine";
import type { EngineMessage } from "../core/engineCore";

/** Output of more than one line, for its command's buffer. */
export interface CommandOutput {
  /** The command (`:ls`); a message no command named is `メッセージ`'s. */
  readonly command: string;
  readonly text: string;
}

/** The buffer of messages of more than one line that no command named. */
export const MESSAGES_OUTPUT = "メッセージ";

export class MessageCenter {
  private readonly seen = new WeakMap<Engine, EngineMessage | undefined>();
  /** One line said since `takeInfo` last took it. */
  private info: string | undefined;
  /** Output said since `takeOutput` last took it. */
  private output: CommandOutput | undefined;
  /** An error said since `takeError` last took it: where it goes is the controller's (`feedback.ts`). */
  private error: EngineMessage | undefined;

  /** Look at `engine`'s message after a command; true when it said something new. */
  note(engine: Engine): boolean {
    const message = engine.message;
    const known = this.seen.has(engine) && this.seen.get(engine) === message;
    this.seen.set(engine, message);
    if (known || message === undefined) return false;
    // Vim says some failures as plain messages (`E385` with 'nowrapscan'):
    // a coded one is an error all the same.
    if (message.error || /^E\d+:/u.test(message.text)) {
      this.error = message;
    } else if (isOutput(message)) {
      this.output = {
        command: message.output ?? MESSAGES_OUTPUT,
        text: message.text,
      };
    } else if (message.text !== "") {
      this.info = message.text;
    }
    return true;
  }

  /** The error said by the commands noted since the last call, if any. */
  takeError(): EngineMessage | undefined {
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

  /** The one line said by the commands noted since the last call, if any. */
  takeInfo(): string | undefined {
    const info = this.info;
    this.info = undefined;
    return info;
  }
}

/** More than one line: an output buffer's, not a notice's. */
export function isOutput(message: EngineMessage): boolean {
  return message.text.includes("\n");
}
