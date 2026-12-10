/**
 * What the status bar's message and the panel show (`docs/editor.md` "The
 * chrome"). An engine keeps its last message until a command says another,
 * so a message is new when it is another object than the one this engine
 * was last seen with. A new one-line message is shown (`shown`, the status
 * bar's); a listing (`table`), a shell command's output (`output`) or a
 * message of more lines opens the panel (Vim's hit-enter prompt), and
 * nothing is shown after it. An error is neither: the controller says it
 * where it belongs (`feedback.ts`), and the status bar's message goes, as
 * it is no longer the last thing said. A command line that ran and said
 * nothing leaves nothing (`:noh`, `/foo`, `:3`): a modern editor does not
 * echo what was typed, and the message from before goes (the controller
 * empties `shown` as the line runs).
 */

import type { Engine, Message } from "../core/engine";

export class MessageCenter {
  private readonly seen = new WeakMap<Engine, Message | undefined>();
  /** The one-line message shown. */
  shown: string | undefined;
  /** The panel's message, while it is open. */
  pager: Message | undefined;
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
    } else if (inPanel(message)) {
      this.pager = message;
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

  closePager(): void {
    this.pager = undefined;
  }
}

/** A listing, an output or more than one line: the panel's, not a one-line message. */
export function inPanel(message: Message): boolean {
  return (
    message.table !== undefined ||
    message.output === true ||
    message.text.includes("\n")
  );
}
