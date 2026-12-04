/**
 * What the status bar's message, the error notification and the panel show
 * (`docs/editor.md` "The chrome"). An engine keeps its last message until a
 * command says another, so a message is new when it is another object than
 * the one this engine was last seen with. A new one-line message is shown
 * (`shown`: the status bar's, or a notification for an error); a listing
 * (`table`), a shell command's output (`output`) or a message of more lines
 * opens the panel (Vim's hit-enter prompt), and nothing is shown after it.
 * A command line that ran and said nothing shows itself (`:noh`, `/foo`),
 * as Vim does.
 */

import type { Engine, Message } from "../core/engine";

export class MessageCenter {
  private readonly seen = new WeakMap<Engine, Message | undefined>();
  /** The one-line message shown. */
  shown: Message | undefined;
  /** The panel's message, while it is open. */
  pager: Message | undefined;
  private echo: string | undefined;
  /** The one-line message is only a command line's echo, not what a command said. */
  private echoing = false;

  /** The line about to run, shown if it says nothing itself. */
  expectEcho(text: string): void {
    this.echo = text;
  }

  /** Look at `engine`'s message after a command; true when what shows changed. */
  note(engine: Engine): boolean {
    const message = engine.message;
    const echo = this.echo;
    this.echo = undefined;
    const known = this.seen.has(engine) && this.seen.get(engine) === message;
    this.seen.set(engine, message);
    if (known || message === undefined) {
      if (echo === undefined) return false;
      this.shown = { text: echo, error: false };
      this.echoing = true;
      return true;
    }
    this.echoing = false;
    if (inPanel(message)) {
      this.pager = message;
      this.shown = undefined;
    } else {
      this.shown = message;
    }
    return true;
  }

  /**
   * Drop the echo of a command line that ran and said nothing, at the next
   * key, as Vim redraws its command line: left up it is a stale `:e file`
   * long after the file is open. True when there was one to drop.
   */
  clearEcho(): boolean {
    if (!this.echoing) return false;
    this.echoing = false;
    this.shown = undefined;
    return true;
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
